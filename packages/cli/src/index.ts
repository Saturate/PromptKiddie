#!/usr/bin/env node
/**
 * `pk`: the PromptKiddie engagement CLI. The orchestrator and sub-agents use this to read
 * and write the engagement database. Thin wrapper over @promptkiddie/core.
 */
import "dotenv/config";
import { Command } from "commander";
import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  generateReport,
  getRepo,
  loadConfig,
} from "@promptkiddie/core";
import { execFileSync, type StdioOptions } from "node:child_process";
import { createRequire } from "node:module";
import { resolveEngagementId, setActiveEngagement } from "./state.js";
import { guardSourceRepo } from "./guards.js";

// Short-circuit for subcommands that don't need the PK API config
if (process.argv[2] === "engage") {
  const { engage } = await import("./engage.js");
  const args = process.argv.slice(3);
  const name = args.find(a => !a.startsWith("-"));
  if (!name) {
    console.error("Usage: pk engage <name> [--target <ip>] [--type ctf|pentest|bugbounty]");
    process.exit(1);
  }
  const getFlag = (flag: string) => { const i = args.indexOf(flag); return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined; };
  await engage(name, {
    target: getFlag("--target"),
    type: getFlag("--type"),
    scope: getFlag("--scope"),
    vpn: getFlag("--vpn"),
    baseDir: getFlag("--base-dir"),
    open: args.includes("--open"),
    force: args.includes("--force"),
  });
  process.exit(0);
}

if (process.argv[2] === "mcp") {
  const esmRequire = createRequire(import.meta.url);
  const mcpEntry = esmRequire.resolve("@promptkiddie/mcp-server");
  execFileSync(process.execPath, [mcpEntry], { stdio: "inherit" });
  process.exit(0);
}

const config = loadConfig();
if (!config.api.url) {
  console.error("[pk] error: api.url not configured. Run 'pk init' or set api.url in .pk/config.toml");
  process.exit(1);
}
const repo = getRepo();
const isContainer = config.container;

const program = new Command();
program
  .name("pk")
  .description("PromptKiddie engagement CLI: log and query the engagement database")
  .version("0.1.0")
  .option("--format <fmt>", "Output format: json | text (default: text for TTY, json for pipes)")
  .enablePositionalOptions()
  .passThroughOptions();

function useText(): boolean {
  const fmt = program.opts().format;
  if (fmt === "json") return false;
  if (fmt === "text") return true;
  return process.stdout.isTTY === true;
}

const out = (v: unknown) => console.log(JSON.stringify(v, null, 2));
const list = (v?: string) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);

function table(rows: Record<string, unknown>[], columns: { key: string; label: string; width?: number }[]) {
  if (!useText() || rows.length === 0) { out(rows); return; }
  const widths = columns.map((c) => {
    const vals = rows.map((r) => String(r[c.key] ?? "").length);
    return Math.max(c.label.length, ...vals, c.width ?? 0);
  });
  const header = columns.map((c, i) => c.label.padEnd(widths[i])).join("  ");
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  console.log(header);
  console.log(sep);
  for (const row of rows) {
    const line = columns.map((c, i) => String(row[c.key] ?? "").padEnd(widths[i])).join("  ");
    console.log(line);
  }
}

// --- engagement ------------------------------------------------------------
const engagement = program.command("engagement").description("Manage engagements");

engagement
  .command("new")
  .requiredOption("--name <name>")
  .requiredOption("--type <type>", "ctf | whitebox | blackbox | bugbounty")
  .option("--scope <scope>", "free-form scope summary")
  .option("--brief <brief>", "engagement brief / description")
  .option("--source-url <url>", "source URL (e.g. THM room, HTB machine)")
  .option("--group <group>", "engagement group (e.g. THM, HTB)")
  .action(async (o) => {
    const row = await repo.createEngagement({ name: o.name, type: o.type, scope: o.scope, brief: o.brief, sourceUrl: o.sourceUrl, group: o.group }) as { id: string };
    await setActiveEngagement(row.id);
    console.error(`Created engagement ${row.id}`);
    out(row);
  });

engagement
  .command("list")
  .action(async () => {
    const rows = await repo.listEngagements() as Array<Record<string, unknown>>;
    table(rows, [
      { key: "name", label: "NAME", width: 20 },
      { key: "type", label: "TYPE", width: 10 },
      { key: "status", label: "STATUS", width: 10 },
      { key: "phase", label: "PHASE", width: 12 },
      { key: "id", label: "ID" },
    ]);
  });

engagement
  .command("use")
  .argument("<id>")
  .action(async (id: string) => {
    const row = await repo.getEngagement(id) as Record<string, string> | null;
    if (!row) throw new Error(`No engagement with id ${id}`);
    await setActiveEngagement(id);
    console.error(`Active engagement: ${row.name} (${id})`);
  });

engagement
  .command("show")
  .argument("[id]")
  .action(async (id?: string) => {
    const eid = await resolveEngagementId(id);
    const eng = await repo.getEngagement(eid);
    if (!eng) throw new Error(`No engagement with id ${eid}`);
    const activity = await repo.listActivity(eid);
    out({
      engagement: eng,
      targets: await repo.listTargets(eid),
      findings: await repo.listFindings(eid),
      objectives: await repo.listObjectives(eid),
      evidence: await repo.listEvidence(eid),
      artifacts: await repo.listArtifacts(eid),
      agentRuns: await repo.listAgentRuns(eid),
      activity: activity.slice(0, 50),
    });
  });

engagement
  .command("status")
  .argument("<status>", "scoping | active | paused | reporting | done")
  .option("--engagement <id>")
  .action(async (status, o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.setEngagementStatus(eid, status));
  });

engagement
  .command("delete")
  .argument("<id>")
  .action(async (id: string) => {
    const row = await repo.deleteEngagement(id);
    if (!row) throw new Error(`No engagement with id ${id}`);
    console.error(`Deleted engagement: ${(row as { name: string }).name} (${id})`);
    out(row);
  });

engagement
  .command("update")
  .argument("<id>")
  .option("--name <name>")
  .option("--brief <brief>")
  .option("--source-url <url>")
  .option("--group <group>")
  .option("--scope <scope>")
  .action(async (id: string, o) => {
    const updates: Record<string, unknown> = {};
    if (o.name !== undefined) updates.name = o.name;
    if (o.brief !== undefined) updates.brief = o.brief;
    if (o.sourceUrl !== undefined) updates.sourceUrl = o.sourceUrl;
    if (o.group !== undefined) updates.group = o.group;
    if (o.scope !== undefined) updates.scope = o.scope;
    out(await repo.updateEngagement(id, updates));
  });

engagement
  .command("phase")
  .argument("[target-phase]", "scoping | recon | enum | exploit | postexploit | report")
  .option("--engagement <id>")
  .action(async (targetPhase: string | undefined, o) => {
    const eid = await resolveEngagementId(o.engagement);
    if (!targetPhase) {
      out(await repo.getPhase(eid));
      return;
    }
    const result = await repo.advancePhase(eid, targetPhase) as { warning?: string; engagement?: { phase: string } };
    if (result.warning) console.error(`Warning: ${result.warning}`);
    out({ phase: result.engagement?.phase, warning: result.warning });
  });

// --- target ----------------------------------------------------------------
const target = program.command("target").description("Manage targets");

target
  .command("add")
  .requiredOption("--kind <kind>", "host | domain | url | app | repo")
  .requiredOption("--id <identifier>", "the target identifier")
  .option("--in-scope", "mark as in scope (only if the RoE covers it)", false)
  .option("--notes <notes>")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(
      await repo.addTarget({
        engagementId: eid,
        kind: o.kind,
        identifier: o.id,
        inScope: o.inScope,
        notes: o.notes,
      }),
    );
  });

target
  .command("list")
  .option("--engagement <id>")
  .action(async (o) => {
    const rows = await repo.listTargets(await resolveEngagementId(o.engagement)) as Array<Record<string, unknown>>;
    table(rows, [
      { key: "kind", label: "KIND", width: 8 },
      { key: "identifier", label: "IDENTIFIER", width: 20 },
      { key: "inScope", label: "IN-SCOPE", width: 8 },
      { key: "notes", label: "NOTES", width: 30 },
      { key: "id", label: "ID" },
    ]);
  });

target
  .command("update")
  .argument("<id>")
  .option("--in-scope", "mark as in scope")
  .option("--no-in-scope", "mark as out of scope")
  .option("--notes <notes>")
  .option("--kind <kind>", "host | domain | url | app | repo")
  .option("--identifier <identifier>")
  .action(async (id: string, o) => {
    const updates: Record<string, unknown> = {};
    if (o.inScope !== undefined) updates.inScope = o.inScope;
    if (o.notes !== undefined) updates.notes = o.notes;
    if (o.kind !== undefined) updates.kind = o.kind;
    if (o.identifier !== undefined) updates.identifier = o.identifier;
    out(await repo.updateTarget(id, updates));
  });

// --- port ------------------------------------------------------------------
const port = program.command("port").description("Manage ports on targets");

port
  .command("add")
  .requiredOption("--target <id>", "target UUID")
  .requiredOption("--port <number>", "port number", parseInt)
  .option("--protocol <proto>", "tcp | udp", "tcp")
  .option("--state <state>", "open | closed | filtered", "open")
  .option("--service <name>", "service name, e.g. http, ssh")
  .option("--ver <version>", "version string")
  .option("--banner <text>", "raw banner")
  .option("--notes <text>")
  .action(async (o) => {
    out(
      await repo.addPort({
        targetId: o.target,
        port: o.port,
        protocol: o.protocol,
        state: o.state,
        service: o.service,
        version: o.ver,
        banner: o.banner,
        notes: o.notes,
      }),
    );
  });

port
  .command("list")
  .requiredOption("--target <id>", "target UUID")
  .action(async (o) => out(await repo.listPorts(o.target)));

// --- finding ---------------------------------------------------------------
const finding = program.command("finding").description("Manage findings");

finding
  .command("add")
  .requiredOption("--title <title>")
  .option("--severity <severity>", "critical | high | medium | low | info", "info")
  .option("--cvss <score>", "CVSS v3.1 base score", parseFloat)
  .option("--cvss-vector <vector>", "CVSS 3.1 vector string")
  .option("--cwe <id>", "CWE identifier, e.g. CWE-89")
  .option("--status <status>", "triage | confirmed | reported | remediated", "triage")
  .option("--owasp <refs>", "comma-separated OWASP refs, e.g. A03:2021")
  .option("--attack <ids>", "comma-separated ATT&CK ids, e.g. T1190")
  .option("--cve <ids>", "comma-separated CVE ids")
  .option("--target <id>", "affected target id")
  .option("--desc <description>")
  .option("--exploit-scenario <text>", "concrete exploit: input and impact")
  .option("--source-ref <ref>", "where untrusted input enters")
  .option("--sink-ref <ref>", "where input is used unsafely")
  .option("--confidence <score>", "0.0-1.0 confidence", parseFloat)
  .option("--remediation <text>")
  .option("--engagement <id>")
  .option("--force", "bypass source-repo guard")
  .action(async (o) => {
    guardSourceRepo(process.cwd(), "finding add", o.force);
    const eid = await resolveEngagementId(o.engagement);
    out(
      await repo.addFinding({
        engagementId: eid,
        title: o.title,
        severity: o.severity,
        cvss: o.cvss,
        cvssVector: o.cvssVector,
        cwe: o.cwe,
        status: o.status,
        owasp: list(o.owasp),
        attackTechniques: list(o.attack),
        cve: list(o.cve),
        targetId: o.target,
        description: o.desc,
        exploitScenario: o.exploitScenario,
        sourceRef: o.sourceRef,
        sinkRef: o.sinkRef,
        confidence: o.confidence,
        remediation: o.remediation,
      }),
    );
  });

finding
  .command("list")
  .option("--engagement <id>")
  .action(async (o) => {
    const rows = await repo.listFindings(await resolveEngagementId(o.engagement)) as Array<Record<string, unknown>>;
    table(rows, [
      { key: "title", label: "TITLE", width: 30 },
      { key: "severity", label: "SEV", width: 8 },
      { key: "status", label: "STATUS", width: 10 },
      { key: "cvss", label: "CVSS", width: 5 },
      { key: "id", label: "ID" },
    ]);
  });

finding
  .command("update")
  .argument("<id>")
  .option("--title <title>")
  .option("--severity <severity>", "critical | high | medium | low | info")
  .option("--cvss <score>", "CVSS v3.1 base score", parseFloat)
  .option("--cvss-vector <vector>", "CVSS 3.1 vector string")
  .option("--cwe <id>", "CWE identifier")
  .option("--status <status>", "triage | confirmed | reported | remediated")
  .option("--owasp <refs>", "comma-separated OWASP refs")
  .option("--attack <ids>", "comma-separated ATT&CK ids")
  .option("--cve <ids>", "comma-separated CVE ids")
  .option("--target <id>", "affected target id")
  .option("--desc <description>")
  .option("--exploit-scenario <text>")
  .option("--source-ref <ref>")
  .option("--sink-ref <ref>")
  .option("--confidence <score>", "0.0-1.0", parseFloat)
  .option("--remediation <text>")
  .option("--verdict <verdict>", "true_positive | false_positive | unverified")
  .option("--verdict-confidence <score>", "0-10 confidence in verdict", parseInt)
  .option("--verdict-reason <text>")
  .action(async (id: string, o) => {
    const updates: Record<string, unknown> = {};
    if (o.title !== undefined) updates.title = o.title;
    if (o.severity !== undefined) updates.severity = o.severity;
    if (o.cvss !== undefined) updates.cvss = o.cvss;
    if (o.cvssVector !== undefined) updates.cvssVector = o.cvssVector;
    if (o.cwe !== undefined) updates.cwe = o.cwe;
    if (o.status !== undefined) updates.status = o.status;
    if (o.owasp !== undefined) updates.owasp = list(o.owasp);
    if (o.attack !== undefined) updates.attackTechniques = list(o.attack);
    if (o.cve !== undefined) updates.cve = list(o.cve);
    if (o.target !== undefined) updates.targetId = o.target;
    if (o.desc !== undefined) updates.description = o.desc;
    if (o.exploitScenario !== undefined) updates.exploitScenario = o.exploitScenario;
    if (o.sourceRef !== undefined) updates.sourceRef = o.sourceRef;
    if (o.sinkRef !== undefined) updates.sinkRef = o.sinkRef;
    if (o.confidence !== undefined) updates.confidence = o.confidence;
    if (o.remediation !== undefined) updates.remediation = o.remediation;
    if (o.verdict !== undefined) updates.verdict = o.verdict;
    if (o.verdictConfidence !== undefined) updates.verdictConfidence = o.verdictConfidence;
    if (o.verdictReason !== undefined) updates.verdictReason = o.verdictReason;
    out(await repo.updateFinding(id, updates));
  });

// --- evidence --------------------------------------------------------------
const ev = program.command("evidence").description("Manage evidence artifacts");

ev.command("add")
  .requiredOption("--path <path>", "path under engagements/<slug>/")
  .requiredOption("--type <type>", "flag | screenshot | scan | output | file")
  .option("--finding <id>", "link to a finding")
  .option("--engagement <id>")
  .option("--force", "bypass source-repo guard")
  .action(async (o) => {
    guardSourceRepo(process.cwd(), "evidence add", o.force);
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.addEvidence({ engagementId: eid, path: o.path, type: o.type, findingId: o.finding }));
  });

ev.command("list")
  .option("--engagement <id>")
  .action(async (o) => out(await repo.listEvidence(await resolveEngagementId(o.engagement))));

// --- objective -------------------------------------------------------------
const objective = program.command("objective").description("Manage CTF objectives / tasks");

objective
  .command("add")
  .requiredOption("--task-number <n>", "task number", parseInt)
  .requiredOption("--title <title>")
  .option("--description <desc>")
  .option("--flag-format <format>", "expected flag format, e.g. THM{...}")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.addObjective({ engagementId: eid, taskNumber: o.taskNumber, title: o.title, description: o.description, flagFormat: o.flagFormat }));
  });

objective
  .command("list")
  .option("--engagement <id>")
  .action(async (o) => out(await repo.listObjectives(await resolveEngagementId(o.engagement))));

objective
  .command("capture")
  .argument("<id>", "objective id")
  .requiredOption("--flag <flag>", "captured flag value")
  .action(async (id: string, o) => out(await repo.captureFlag(id, o.flag)));

// --- artifact --------------------------------------------------------------
const artifact = program.command("artifact").description("Manage artifacts (loot, creds, docs)");

artifact
  .command("add")
  .requiredOption("--title <title>")
  .requiredOption("--type <type>", "credential | loot | document | config | other")
  .option("--content <content>", "inline content")
  .option("--path <path>", "path to artifact file")
  .option("--finding <id>", "link to a finding")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.addArtifact({ engagementId: eid, title: o.title, type: o.type, content: o.content, path: o.path, findingId: o.finding }));
  });

artifact
  .command("list")
  .option("--engagement <id>")
  .action(async (o) => out(await repo.listArtifacts(await resolveEngagementId(o.engagement))));

// --- activity --------------------------------------------------------------
const act = program.command("activity").description("Append-only audit trail");

act.command("log")
  .requiredOption("--phase <phase>", "scoping | recon | enum | exploit | postexploit | report")
  .requiredOption("--action <action>")
  .option("--command <command>")
  .option("--actor <actor>", "orchestrator | agent | human", isContainer ? "agent" : "orchestrator")
  .option("--result <evidenceId>")
  .option("--engagement <id>")
  .option("--force", "bypass source-repo guard")
  .action(async (o) => {
    guardSourceRepo(process.cwd(), "activity log", o.force);
    const eid = await resolveEngagementId(o.engagement);
    out(
      await repo.logActivity({
        engagementId: eid,
        phase: o.phase,
        action: o.action,
        command: o.command,
        actor: o.actor,
        resultEvidenceId: o.result,
      }),
    );
  });

act.command("list")
  .option("--engagement <id>")
  .action(async (o) => out(await repo.listActivity(await resolveEngagementId(o.engagement))));

// --- service ---------------------------------------------------------------
const svc = program.command("service").description("Manage discovered services on targets");

svc.command("add")
  .requiredOption("--target <id>", "Target UUID")
  .option("--port <port>", "Port number", parseInt)
  .option("--protocol <proto>", "Protocol (tcp/udp)", "tcp")
  .option("--name <name>", "Service name (http, ssh, imap)")
  .option("--product <product>", "Product name (nginx, OpenSSH)")
  .option("--ver <version>", "Version string")
  .option("--cpe <cpe>", "CPE string")
  .option("--banner <banner>", "Raw banner text")
  .option("--os <os>", "OS hint")
  .option("--tech <csv>", "Comma-separated tech stack (php,mysql)")
  .option("--notes <notes>", "Free text notes")
  .option("--discovered-by <who>", "Action or agent that found it")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    const row = await repo.addService({
      engagementId: eid,
      targetId: o.target,
      port: o.port,
      protocol: o.protocol,
      name: o.name,
      product: o.product,
      version: o.ver,
      cpe: o.cpe,
      banner: o.banner,
      os: o.os,
      tech: list(o.tech) ?? [],
      notes: o.notes,
      discoveredBy: o.discoveredBy,
    });
    out(row);
  });

svc.command("update")
  .argument("<id>", "Service UUID")
  .option("--ver <version>", "Version string")
  .option("--name <name>", "Service name")
  .option("--product <product>", "Product name")
  .option("--cpe <cpe>", "CPE string")
  .option("--banner <banner>", "Raw banner")
  .option("--os <os>", "OS hint")
  .option("--tech <csv>", "Comma-separated tech stack")
  .option("--notes <notes>", "Free text notes")
  .action(async (id, o) => {
    const input: Record<string, unknown> = {};
    if (o.ver !== undefined) input.version = o.ver;
    if (o.name !== undefined) input.name = o.name;
    if (o.product !== undefined) input.product = o.product;
    if (o.cpe !== undefined) input.cpe = o.cpe;
    if (o.banner !== undefined) input.banner = o.banner;
    if (o.os !== undefined) input.os = o.os;
    if (o.tech !== undefined) input.tech = list(o.tech);
    if (o.notes !== undefined) input.notes = o.notes;
    out(await repo.updateService(id, input));
  });

svc.command("app")
  .argument("<id>", "Service UUID")
  .requiredOption("--name <name>", "Application name (Roundcube, OpenSTAManager)")
  .option("--ver <version>", "Application version")
  .option("--path <path>", "URL path (e.g. /roundcube)")
  .option("--tech <csv>", "Comma-separated tech stack")
  .action(async (id, o) => {
    out(await repo.addServiceApp(id, {
      name: o.name, version: o.ver, path: o.path, tech: list(o.tech),
    }));
  });

svc.command("cred")
  .argument("<id>", "Service UUID")
  .requiredOption("--user <username>", "Username")
  .option("--pass <password>", "Password")
  .option("--hash <hash>", "Password hash")
  .option("--hash-type <type>", "Hash type (bcrypt, ntlm, sha1)")
  .requiredOption("--source <source>", "Where this credential came from")
  .option("--verified", "Mark as verified", false)
  .action(async (id, o) => {
    out(await repo.addServiceCred(id, {
      username: o.user, password: o.pass, hash: o.hash,
      hashType: o.hashType, source: o.source, verified: o.verified,
    }));
  });

svc.command("cve")
  .argument("<id>", "Service UUID")
  .requiredOption("--cve <id>", "CVE identifier (CVE-2025-69212)")
  .option("--cvss <score>", "CVSS score", parseFloat)
  .option("--severity <sev>", "Severity (critical/high/medium/low/info)")
  .option("--status <status>", "suspected|confirmed|not_vulnerable", "suspected")
  .option("--poc-url <url>", "PoC URL")
  .option("--notes <notes>", "Notes")
  .action(async (id, o) => {
    out(await repo.addServiceCve(id, {
      id: o.cve, cvss: o.cvss, severity: o.severity,
      status: o.status, pocUrl: o.pocUrl, notes: o.notes,
    }));
  });

svc.command("list")
  .option("--target <id>", "Filter by target UUID")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    const rows = await repo.listServices(eid, o.target ? { targetId: o.target } : undefined) as Array<Record<string, unknown>>;
    if (!useText()) { out(rows); return; }
    const display = rows.map((r) => ({
      ...r,
      apps: Array.isArray(r.apps) ? r.apps.length : 0,
      creds: Array.isArray(r.creds) ? r.creds.length : 0,
      cves: Array.isArray(r.cves) ? r.cves.length : 0,
    }));
    table(display, [
      { key: "port", label: "PORT", width: 6 },
      { key: "product", label: "PRODUCT", width: 15 },
      { key: "version", label: "VERSION", width: 10 },
      { key: "name", label: "SVC", width: 6 },
      { key: "apps", label: "APPS", width: 4 },
      { key: "creds", label: "CREDS", width: 5 },
      { key: "cves", label: "CVES", width: 4 },
      { key: "id", label: "ID" },
    ]);
  });

svc.command("show")
  .argument("<id>", "Service UUID")
  .action(async (id) => out(await repo.getService(id)));

svc.command("creds")
  .description("Dump all credentials across all services")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.listAllCreds(eid));
  });

// --- version (deprecated alias for pk service add) ---------------------------
program
  .command("version")
  .description("[Deprecated] Use 'pk service add' instead. Logs a discovered version.")
  .requiredOption("--product <name>", "Product/service name")
  .requiredOption("--ver <version>", "Version string")
  .option("--port <port>", "Port where the service was found", parseInt)
  .option("--service <service>", "Service name (http, ssh, etc.)")
  .option("--engagement <id>")
  .action(async (o) => {
    console.error("[version] Deprecated: use 'pk service add --product X --ver Y' instead.");
    const eid = await resolveEngagementId(o.engagement);
    const targets = await repo.listTargets(eid) as Array<{ id: string; inScope: boolean }>;
    const target = targets.find((t) => t.inScope) ?? targets[0];
    if (!target) return program.error("No targets found for engagement");
    const row = await repo.addService({
      engagementId: eid,
      targetId: target.id,
      port: o.port,
      name: o.service,
      product: o.product,
      version: o.ver,
    });
    out(row);
  });

// --- event -------------------------------------------------------------------
const event = program.command("event").description("Domain events for reactive playbooks");

event
  .command("emit")
  .requiredOption("--type <type>", "event type, e.g. PortDiscovered")
  .requiredOption("--payload <json>", "JSON payload")
  .option("--source <source>", "event source", "cli")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(o.payload) as Record<string, unknown>;
    } catch {
      return program.error(`Invalid JSON payload: ${o.payload}`);
    }
    out(await repo.emitEvent(eid, o.type, payload, o.source));
  });

event
  .command("list")
  .option("--type <type>", "filter by event type")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.listEvents(eid, o.type ? { type: o.type } : undefined));
  });

// --- intent (ARTEX planner loop) --------------------------------------------
const intent = program.command("intent").description("Exploration intents (ARTEX planner loop)");

intent
  .command("queue")
  .description("Queue the next unit of work; deduped on the normalized goal")
  .requiredOption("--goal <goal>", "one concrete direction to explore next")
  .option("--rationale <text>", "why this is worth exploring now")
  .option("--round <n>", "planner round", (v) => parseInt(v, 10))
  .option("--engagement <id>")
  .option("--force", "bypass source-repo guard")
  .action(async (o) => {
    guardSourceRepo(process.cwd(), "intent queue", o.force);
    const eid = await resolveEngagementId(o.engagement);
    const { id, inserted } = await repo.addIntent({ engagementId: eid, goal: o.goal, rationale: o.rationale, round: o.round });
    if (inserted) {
      await repo.emitEvent(eid, "IntentQueued", { id, goal: o.goal, rationale: o.rationale, round: o.round }, "planner");
    }
    out({ queued: inserted, id, duplicate: !inserted });
  });

intent
  .command("list")
  .option("--engagement <id>")
  .action(async (o) => {
    out(await repo.listIntents(await resolveEngagementId(o.engagement)));
  });

// --- goal (ARTEX planner verdict) -------------------------------------------
const goal = program.command("goal").description("ARTEX planner goal verdict");

goal
  .command("judge")
  .description("Signal the goal verdict and end the planner loop")
  .requiredOption("--verdict <verdict>", "proven | exhausted")
  .option("--summary <text>", "short rationale")
  .option("--engagement <id>")
  .option("--force", "bypass source-repo guard")
  .action(async (o) => {
    guardSourceRepo(process.cwd(), "goal judge", o.force);
    if (o.verdict !== "proven" && o.verdict !== "exhausted") {
      return program.error(`verdict must be 'proven' or 'exhausted', got '${o.verdict}'`);
    }
    const eid = await resolveEngagementId(o.engagement);
    const type = o.verdict === "proven" ? "GoalProven" : "GoalExhausted";
    out(await repo.emitEvent(eid, type, { reason: o.summary }, "planner"));
  });

// --- discovery ---------------------------------------------------------------
const discovery = program.command("discovery").description("Knowledge atoms (positive/negative/attempted)");

discovery
  .command("add")
  .requiredOption("--type <type>", "positive | negative | attempted")
  .requiredOption("--category <category>", "e.g. port, hostname, version, vuln")
  .requiredOption("--summary <summary>")
  .option("--detail <json>", "JSON detail object")
  .option("--source-event <id>", "source event UUID")
  .option("--parent <id>", "parent discovery UUID")
  .option("--engagement <id>")
  .action(async (o) => {
    const validTypes = ["positive", "negative", "attempted"];
    if (!validTypes.includes(o.type)) {
      return program.error(`Invalid type "${o.type}". Must be: ${validTypes.join(", ")}`);
    }
    const eid = await resolveEngagementId(o.engagement);
    let detail: Record<string, unknown> | undefined;
    if (o.detail) {
      try {
        detail = JSON.parse(o.detail) as Record<string, unknown>;
      } catch {
        return program.error(`Invalid JSON detail: ${o.detail}`);
      }
    }
    out(await repo.addDiscovery({
      engagementId: eid,
      type: o.type,
      category: o.category,
      summary: o.summary,
      detail,
      sourceEventId: o.sourceEvent,
      parentId: o.parent,
    }));
  });

discovery
  .command("list")
  .option("--category <category>", "filter by category")
  .option("--type <type>", "filter by type: positive | negative | attempted")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.listDiscoveries(eid, {
      category: o.category,
      type: o.type,
    }));
  });

// --- context (LLM context payload) ------------------------------------------
program
  .command("context")
  .description("Output the structured LLM context payload for the active engagement")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.getDiscoverySummary(eid));
  });

// --- daemon ----------------------------------------------------------------
program
  .command("daemon")
  .description("Start the event-driven daemon for an engagement")
  .option("--engagement <id>")
  .option("--mode <mode>", "Execution mode: race, standard, methodical, or learning")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    const validModes = ["race", "standard", "methodical", "learning"];
    if (o.mode && !validModes.includes(o.mode)) {
      console.error(`Invalid mode "${o.mode}". Valid modes: ${validModes.join(", ")}`);
      process.exit(1);
    }
    const { startDaemon } = await import("@promptkiddie/daemon");
    await startDaemon({
      engagementId: eid,
      mode: o.mode,
      onEvent: (e) => console.log(`[event] ${e.type}: ${JSON.stringify(e.payload).slice(0, 100)}`),
      onActionStart: (name) => console.log(`[action] started: ${name}`),
      onActionEnd: (name) => console.log(`[action] finished: ${name}`),
      onOutput: (action, line) => console.log(`[${action}] ${line}`),
    });
  });

// --- agent run bookkeeping -------------------------------------------------
const agent = program.command("agent").description("Sub-agent run bookkeeping");

agent
  .command("start")
  .requiredOption("--agent <name>")
  .requiredOption("--phase <phase>")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.startAgentRun({ engagementId: eid, agent: o.agent, phase: o.phase }));
  });

agent
  .command("finish")
  .argument("<runId>")
  .requiredOption("--status <status>", "ok | failed")
  .option("--summary <text>")
  .action(async (runId, o) =>
    out(await repo.finishAgentRun({ runId, status: o.status, summary: o.summary })),
  );

// --- think (agent reasoning log) -------------------------------------------
program
  .command("think")
  .description("Log agent reasoning/thinking to the agent log")
  .argument("<message>", "what you're thinking, observing, or deciding")
  .option("--phase <phase>", "current phase", "recon")
  .option("--agent <name>", "agent name", "agent")
  .option("--category <cat>", "hypothesis | decision | observation | stuck | progress")
  .option("--engagement <id>")
  .action(async (message: string, o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.addAgentLog({
      engagementId: eid,
      agent: o.agent,
      phase: o.phase,
      message,
      category: o.category,
    }));
  });

// --- vpn (manage VPN profiles) -----------------------------------------------

const VPN_SUBNETS = ["10.129.0.0/16", "10.10.0.0/15", "10.13.37.0/24"];

function exec(cmd: string, args: string[], opts: { timeout?: number; stdio?: StdioOptions } = {}): string {
  return execFileSync(cmd, args, { timeout: opts.timeout ?? 10000, stdio: opts.stdio ?? "pipe" }).toString().trim();
}

function detectColima(): { isColima: boolean; vmIP: string | null } {
  try {
    const list = exec("colima", ["list", "--json"]);
    const info = JSON.parse(list);
    if (info?.status === "Running" && info?.address) {
      return { isColima: true, vmIP: info.address };
    }
  } catch {}
  return { isColima: false, vmIP: null };
}

function colimaExec(args: string, timeout = 15000): string {
  return execFileSync("colima", ["ssh", "--", "sudo", "sh", "-c", args],
    { timeout, stdio: "pipe" }).toString().trim();
}

function checkDualVPN() {
  try {
    const ps = exec("ps", ["aux"]);
    if (/OpenVPN Connect/i.test(ps)) {
      console.error("[vpn] WARNING: OpenVPN Connect is running on the host.");
      console.error("[vpn] Disconnect it to avoid routing conflicts.");
    }
  } catch {}
}

const vpn = program.command("vpn").description("Manage VPN connections")
  .hook("preAction", () => {
    if (isContainer) { console.error("VPN commands are not available inside agent containers."); process.exit(1); }
  });

function dockerExec(container: string) {
  return async (args: string[], timeout = 30000) => {
    const { execFile } = await import("node:child_process");
    return new Promise<string>((resolve, reject) => {
      execFile("docker", ["exec", container, ...args], { timeout }, (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      });
    });
  };
}

function listProfiles(): string[] {
  const vpnDir = config.vpn.config_path;
  try {
    return readdirSync(vpnDir)
      .filter((f) => f.endsWith(".ovpn"))
      .map((f) => f.replace(/\.ovpn$/, ""));
  } catch {
    return [];
  }
}

vpn
  .command("up")
  .description("Connect a VPN profile")
  .argument("[name]", "profile name (filename without .ovpn)")
  .action(async (name?: string) => {
    const profiles = listProfiles();

    if (profiles.length === 0) {
      console.error("[vpn] No .ovpn files found in " + config.vpn.config_path + "/");
      console.error("[vpn] Add one with: pk vpn add <name> /path/to/config.ovpn");
      process.exit(1);
    }

    if (!name) {
      if (profiles.length === 1) {
        name = profiles[0];
      } else {
        console.error("[vpn] Multiple profiles found. Specify one:");
        for (const p of profiles) console.error(`  pk vpn up ${p}`);
        process.exit(1);
      }
    }

    if (!profiles.includes(name)) {
      console.error(`[vpn] Profile "${name}" not found. Available: ${profiles.join(", ")}`);
      process.exit(1);
    }

    checkDualVPN();

    const colima = detectColima();
    const configFile = join(config.vpn.config_path, `${name}.ovpn`);
    const container = config.worker.container;
    const run = dockerExec(container);

    if (colima.isColima && colima.vmIP) {
      // --- macOS + Colima: VPN in the VM for transparent host routing ---
      console.error(`[vpn] Colima detected (${colima.vmIP}). Running VPN in VM for transparent host access.`);

      // Resolve absolute config path for VM (host fs is mounted)
      const absConfig = resolve(configFile);

      // Kill any existing VPN
      try { colimaExec("pkill -9 openvpn || true"); } catch {}
      // Also kill any VPN in the container to avoid dual connections
      try { await run(["sh", "-c", "pkill -9 openvpn || true"]); } catch {}
      await new Promise((r) => setTimeout(r, 500));

      // Start OpenVPN in VM
      console.error(`[vpn] Connecting profile "${name}"...`);
      let vmStarted = true;
      try {
        colimaExec(`openvpn --config "${absConfig}" --daemon --log /var/log/openvpn.log`);
      } catch (e: any) {
        console.error(`[vpn] Failed to start OpenVPN in VM: ${e.message}`);
        console.error("[vpn] Falling back to container mode...");
        vmStarted = false;
      }

      // Wait for tun0 (skip if openvpn failed to start)
      let tunIP = "";
      for (let i = 0; vmStarted && i < 30; i++) {
        try {
          const out = colimaExec("ip -4 addr show tun0");
          const m = out.match(/inet ([\d.]+)/);
          if (m) { tunIP = m[1]; break; }
        } catch {}
        await new Promise((r) => setTimeout(r, 1000));
      }

      if (tunIP) {
        console.error(`[vpn] Connected: tun0 = ${tunIP} [${name}]`);

        // Enable forwarding + NAT in VM
        try {
          colimaExec("echo 1 > /proc/sys/net/ipv4/ip_forward");
          colimaExec(
            "iptables -t nat -C POSTROUTING -o tun0 -j MASQUERADE 2>/dev/null || " +
            "iptables -t nat -A POSTROUTING -o tun0 -j MASQUERADE"
          );
          // Accept forwarded traffic on the routable interface (col0)
          colimaExec(
            "iptables -C FORWARD -i col0 -o tun0 -j ACCEPT 2>/dev/null || " +
            "iptables -A FORWARD -i col0 -o tun0 -j ACCEPT"
          );
          colimaExec(
            "iptables -C FORWARD -i tun0 -o col0 -m state --state RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || " +
            "iptables -A FORWARD -i tun0 -o col0 -m state --state RELATED,ESTABLISHED -j ACCEPT"
          );
        } catch {
          console.error("[vpn] Warning: could not configure VM forwarding");
        }

        // Add host routes (best-effort, containers route through VM natively)
        const isMac = process.platform === "darwin";
        let routesAdded = 0;
        let routesFailed = false;
        for (const subnet of VPN_SUBNETS) {
          try {
            if (isMac) {
              exec("sudo", ["route", "-n", "add", "-net", subnet, colima.vmIP!], { timeout: 5000, stdio: "pipe" });
            } else {
              exec("sudo", ["ip", "route", "add", subnet, "via", colima.vmIP!], { timeout: 5000, stdio: "pipe" });
            }
            routesAdded++;
          } catch (e: any) {
            if (e.message?.includes("password") || e.message?.includes("sudo") || e.status === 1) {
              routesFailed = true;
            }
          }
        }

        if (routesAdded > 0) {
          console.error(`[vpn] Host routes -> ${colima.vmIP} (transparent from host)`);
        } else if (routesFailed) {
          console.error(`[vpn] Host routes skipped (sudo not available). Containers route through VM natively.`);
          console.error(`[vpn] For host access, run: sudo route -n add -net 10.129.0.0/16 ${colima.vmIP}`);
          console.error(`[vpn] Or once: echo "$USER ALL=(ALL) NOPASSWD: /sbin/route" | sudo tee /etc/sudoers.d/pk-routes`);
        } else {
          console.error(`[vpn] Host routes already configured (${colima.vmIP})`);
        }

        // Save state (sanitize for shell)
        const safeName = name.replace(/[^a-zA-Z0-9._-]/g, "_");
        try { colimaExec(`printf '%s' "${safeName}" > /tmp/.pk-vpn-profile`); } catch {}
        return;
      } else {
        console.error("[vpn] WARNING: tun0 not up in VM after 30s, falling back to container mode");
      }
    }

    // --- Linux / fallback: VPN in the container ---
    console.error("[vpn] Running VPN in worker container.");

    // Kill any running VPN and clean up stale tun devices
    try { await run(["pkill", "-9", "openvpn"]); } catch {}
    await new Promise((r) => setTimeout(r, 500));
    try {
      const links = await run(["sh", "-c", "ip -o link show | grep tun | awk -F: '{print $2}' | tr -d ' '"]);
      for (const dev of links.trim().split("\n").filter(Boolean)) {
        await run(["ip", "link", "delete", dev]);
      }
    } catch {}

    const configPath = `/vpn/${name}.ovpn`;
    console.error(`[vpn] Connecting profile "${name}"...`);
    await run(["openvpn", "--config", configPath, "--daemon", "--log", "/var/log/openvpn.log"]);
    const safeName = name.replace(/[^a-zA-Z0-9._-]/g, "_");
    await run(["sh", "-c", `printf '%s' "${safeName}" > /tmp/.pk-vpn-profile`]);

    for (let i = 0; i < 30; i++) {
      try {
        const out = await run(["ip", "-4", "addr", "show", "tun0"]);
        const match = out.match(/inet ([\d.]+)/);
        if (match) {
          console.error(`[vpn] Connected: tun0 = ${match[1]} [${name}]`);

          // On Linux, container IPs are routable - set up host routes
          if (process.platform === "linux") {
            try {
              const cIP = exec("docker", ["inspect", container, "--format",
                "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"]);
              if (cIP) {
                await run(["sh", "-c", "echo 1 > /proc/sys/net/ipv4/ip_forward"]);
                await run(["sh", "-c",
                  "iptables -t nat -C POSTROUTING -o tun0 -j MASQUERADE 2>/dev/null || " +
                  "iptables -t nat -A POSTROUTING -o tun0 -j MASQUERADE"
                ]);
                for (const subnet of VPN_SUBNETS) {
                  try {
                    exec("sudo", ["ip", "route", "add", subnet, "via", cIP],
                      { timeout: 15000, stdio: "inherit" });
                  } catch {}
                }
                console.error(`[vpn] Host routes -> ${cIP} (transparent from host)`);
              }
            } catch {}
          }
          return;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 1000));
    }
    console.error("[vpn] WARNING: tun0 not up after 30s. Check: docker exec " + container + " cat /var/log/openvpn.log");
  });

vpn
  .command("down")
  .description("Disconnect the active VPN")
  .action(async () => {
    const container = config.worker.container;
    const run = dockerExec(container);
    const colima = detectColima();

    // Always kill VPN in the container (covers fallback mode)
    try { await run(["pkill", "-9", "openvpn"]); } catch {}
    try { await run(["rm", "-f", "/tmp/.pk-vpn-profile"]); } catch {}

    if (colima.isColima && colima.vmIP) {
      // Also kill VPN in VM and clean up host routes
      try { colimaExec("pkill -9 openvpn || true"); } catch {}
      try { colimaExec("rm -f /tmp/.pk-vpn-profile"); } catch {}

      const isMac = process.platform === "darwin";
      for (const subnet of VPN_SUBNETS) {
        try {
          if (isMac) {
            exec("sudo", ["route", "-n", "delete", "-net", subnet, colima.vmIP!],
              { timeout: 15000, stdio: "inherit" });
          } else {
            exec("sudo", ["ip", "route", "del", subnet, "via", colima.vmIP!],
              { timeout: 15000, stdio: "inherit" });
          }
        } catch {}
      }
      console.error("[vpn] Stopped (routes removed)");
    } else {
      console.error("[vpn] Stopped");
    }
  });

vpn
  .command("status")
  .description("Show active VPN connection and profile")
  .action(async () => {
    const container = config.worker.container;
    const run = dockerExec(container);
    const colima = detectColima();

    // Check VM first (Colima mode)
    if (colima.isColima) {
      try {
        const out = colimaExec("ip -4 addr show tun0 2>/dev/null || true");
        const ipMatch = out.match(/inet ([\d.]+)/);
        if (ipMatch) {
          let profile = "";
          try { profile = colimaExec("cat /tmp/.pk-vpn-profile 2>/dev/null || true").trim(); } catch {}
          console.log(profile
            ? `VPN: connected (${ipMatch[1]}) [${profile}] (VM mode, host transparent via ${colima.vmIP})`
            : `VPN: connected (${ipMatch[1]}) (VM mode, host transparent via ${colima.vmIP})`);
          return;
        }
      } catch {}
    }

    // Check container
    try {
      const out = await run(["ip", "-4", "addr", "show", "tun0"]);
      const ipMatch = out.match(/inet ([\d.]+)/);
      if (!ipMatch) { console.log("VPN: disconnected"); return; }
      let profile = "";
      try { profile = (await run(["cat", "/tmp/.pk-vpn-profile"])).trim(); } catch {}
      console.log(profile
        ? `VPN: connected (${ipMatch[1]}) [${profile}] (container mode)`
        : `VPN: connected (${ipMatch[1]}) (container mode)`);
    } catch {
      console.log("VPN: disconnected");
    }
  });

vpn
  .command("list")
  .description("List available VPN profiles")
  .action(async () => {
    const profiles = listProfiles();
    if (profiles.length === 0) {
      console.error("No .ovpn files in " + config.vpn.config_path + "/");
      console.error("Add one with: pk vpn add <name> /path/to/config.ovpn");
      return;
    }
    let activeProfile = "";
    try {
      const container = config.worker.container;
      const run = dockerExec(container);
      activeProfile = (await run(["cat", "/tmp/.pk-vpn-profile"])).trim();
    } catch {}
    for (const p of profiles) {
      const marker = p === activeProfile ? " (active)" : "";
      console.log(`  ${p}${marker}`);
    }
  });

vpn
  .command("add")
  .description("Import a .ovpn file as a named profile")
  .argument("<name>", "profile name")
  .argument("<path>", "path to .ovpn file")
  .action(async (name: string, srcPath: string) => {
    if (!existsSync(srcPath)) {
      console.error(`[vpn] File not found: ${srcPath}`);
      process.exit(1);
    }
    const dest = join(config.vpn.config_path, `${name}.ovpn`);
    copyFileSync(srcPath, dest);
    console.error(`[vpn] Added profile "${name}" -> ${dest}`);
  });

// --- tmux (sessions inside containers, formerly "shell") ---------------------
const tmux = program.command("tmux").description("Manage tmux sessions inside containers");

tmux
  .command("new")
  .description("Create a named tmux session in the active container")
  .argument("<name>", "session name")
  .option("--container <name>", "container to use (default: pk-worker)")
  .action(async (name: string, o) => {
    const container = o.container ?? config.worker.container;
    const { spawnSync } = await import("node:child_process");
    spawnSync("docker", ["exec", container, "tmux", "new-session", "-d", "-s", name], { stdio: "inherit" });
    console.log(`Session '${name}' created in ${container}`);
  });

tmux
  .command("attach")
  .description("Attach to a tmux session")
  .argument("<name>", "session name")
  .option("--container <name>")
  .action(async (name: string, o) => {
    const container = o.container ?? config.worker.container;
    const { spawnSync } = await import("node:child_process");
    spawnSync("docker", ["exec", "-it", container, "tmux", "attach-session", "-t", name], { stdio: "inherit" });
  });

tmux
  .command("list")
  .description("List tmux sessions")
  .option("--container <name>")
  .action(async (o) => {
    const container = o.container ?? config.worker.container;
    const { execFile: exec } = await import("node:child_process");
    exec("docker", ["exec", container, "tmux", "list-sessions"], (err, stdout) => {
      if (err) { console.log("No active sessions"); return; }
      console.log(stdout);
    });
  });

tmux
  .command("kill")
  .description("Kill a tmux session")
  .argument("<name>", "session name")
  .option("--container <name>")
  .action(async (name: string, o) => {
    const container = o.container ?? config.worker.container;
    const { execFile: exec } = await import("node:child_process");
    exec("docker", ["exec", container, "tmux", "kill-session", "-t", name], (err) => {
      if (err) console.error(`Failed to kill session: ${err.message}`);
      else console.log(`Session '${name}' killed`);
    });
  });

// --- webshell (registered webshell sessions) ---------------------------------
const ws = program.command("webshell").description("Manage webshell sessions (auto-logged)");

ws.command("register")
  .description("Register a webshell URL for the active engagement")
  .argument("<url>", "webshell URL, e.g. http://target/shell.php")
  .option("--name <name>", "short name for this webshell")
  .option("--param <param>", "query/post parameter name for commands", "cmd")
  .option("--engagement <id>")
  .action(async (url: string, o) => {
    const eid = await resolveEngagementId(o.engagement);
    out(await repo.registerWebshell(eid, { name: o.name ?? "", url, param: o.param }));
  });

ws.command("list")
  .description("List registered webshells for the active engagement")
  .option("--engagement <id>")
  .action(async (o) => out(await repo.listWebshells(await resolveEngagementId(o.engagement))));

ws.command("exec")
  .description("Execute a command via a registered webshell (auto-logged)")
  .argument("<shell>", "webshell name or URL")
  .argument("<command...>", "command to execute on target")
  .option("--method <method>", "HTTP method: GET or POST", "POST")
  .option("--max-output <bytes>", "max bytes returned to caller", parseInt, 4096)
  .option("--engagement <id>")
  .action(async (shellName: string, command: string[], o) => {
    const eid = await resolveEngagementId(o.engagement);
    const shell = await repo.getWebshell(eid, shellName) as { name: string; url: string; param: string } | null;
    if (!shell) throw new Error(`No webshell "${shellName}". Run: pk webshell register <url> --name ${shellName}`);

    const cmdStr = command.join(" ");
    const start = Date.now();
    const container = config.worker.container;

    const { execFile: exec } = await import("node:child_process");
    const curlArgs = o.method === "GET"
      ? ["curl", "-s", `${shell.url}?${shell.param}=${encodeURIComponent(cmdStr)}`]
      : ["curl", "-s", shell.url, "--data-urlencode", `${shell.param}=${cmdStr}`];

    const result = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
      exec(
        "docker",
        ["exec", "-e", "PK_EXEC=1", container, ...curlArgs],
        { maxBuffer: 10 * 1024 * 1024, timeout: 300000 },
        (err, stdout, stderr) => {
          resolve({
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            code: err && "code" in err ? (err.code as number) : err ? 1 : 0,
          });
        },
      );
    });

    const duration = Date.now() - start;
    const eng = await repo.getEngagement(eid) as { phase?: string } | null;
    const phase_ = eng?.phase ?? "exploit";

    await repo.logActivity({
      engagementId: eid,
      phase: phase_,
      action: `[webshell:${shell.name}] ${cmdStr} (${duration}ms, exit ${result.code})`,
      command: `pk webshell exec ${shell.name} ${cmdStr}`,
      actor: "agent",
    });

    await repo.recordExecOutcome(eid, `webshell:${shell.name} ${cmdStr}`, shell.url, result.code).catch(() => {});

    const fullOutput = result.stdout + result.stderr;
    const maxBytes = o.maxOutput;

    if (fullOutput.length > maxBytes) {
      const { mkdirSync, writeFileSync } = await import("node:fs");
      const engRow = await repo.getEngagement(eid);
      const slug = (engRow as Record<string, string> | null)?.slug ?? eid;
      const dir = `engagements/${slug}/webshell`;
      mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const outPath = `${dir}/${shell.name}-${ts}.txt`;
      writeFileSync(outPath, fullOutput);
      await repo.addEvidence({ engagementId: eid, path: outPath, type: "output" });

      process.stdout.write(fullOutput.slice(0, maxBytes));
      process.stderr.write(`\n[truncated: ${fullOutput.length} bytes total, full output at ${outPath}]\n`);
    } else {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    process.exitCode = result.code;
  });

// --- ssh (key plant helper) --------------------------------------------------
program
  .command("ssh-plant")
  .description("Generate an SSH key pair and install the public key on a target via a webshell or command execution")
  .requiredOption("--user <user>", "Target username to plant the key for")
  .requiredOption("--webshell <name>", "Webshell name (registered with pk webshell register) OR a direct URL")
  .option("--home <path>", "Home directory override (default: /home/<user>)")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    const { execFileSync: efs } = await import("node:child_process");
    const { mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
    const container = config.worker.container;

    const keyDir = `engagements/${((await repo.getEngagement(eid)) as Record<string, string> | null)?.slug ?? eid}/ssh`;
    mkdirSync(keyDir, { recursive: true });
    const keyPath = `${keyDir}/${o.user}_ed25519`;

    // Generate key pair in worker
    try {
      efs("docker", ["exec", "-e", "PK_EXEC=1", container, "ssh-keygen", "-t", "ed25519", "-f", `/tmp/pk_ssh_${o.user}`, "-N", "", "-q"],
        { timeout: 10000, stdio: "pipe" });
    } catch { /* key may already exist */ }

    const pubKey = efs("docker", ["exec", container, "cat", `/tmp/pk_ssh_${o.user}.pub`],
      { timeout: 5000 }).toString().trim();
    const privKey = efs("docker", ["exec", container, "cat", `/tmp/pk_ssh_${o.user}`],
      { timeout: 5000 }).toString();

    // Save private key locally
    writeFileSync(keyPath, privKey, { mode: 0o600 });
    console.error(`[ssh-plant] Private key saved: ${keyPath}`);

    // Install public key on target via webshell
    const home = o.home ?? `/home/${o.user}`;
    const installCmd = `mkdir -p ${home}/.ssh && echo '${pubKey}' >> ${home}/.ssh/authorized_keys && chmod 700 ${home}/.ssh && chmod 600 ${home}/.ssh/authorized_keys`;

    const shell = await repo.getWebshell(eid, o.webshell) as { name: string; url: string; param: string } | null;
    if (shell) {
      efs("docker", ["exec", "-e", "PK_EXEC=1", container, "curl", "-s", shell.url, "--data-urlencode", `${shell.param}=${installCmd}`],
        { timeout: 15000, stdio: "pipe" });
      console.error(`[ssh-plant] Public key installed via webshell "${shell.name}"`);
    } else {
      console.error(`[ssh-plant] No webshell "${o.webshell}" found. Run manually on target:`);
      console.error(`  ${installCmd}`);
    }

    // Copy private key into worker for SSH access
    efs("docker", ["exec", container, "cp", `/tmp/pk_ssh_${o.user}`, `/root/.ssh/pk_${o.user}`],
      { timeout: 5000, stdio: "pipe" });
    efs("docker", ["exec", container, "chmod", "600", `/root/.ssh/pk_${o.user}`],
      { timeout: 5000, stdio: "pipe" });

    await repo.logActivity({
      engagementId: eid,
      phase: "exploit",
      action: `[ssh-plant] Key planted for ${o.user} at ${home}/.ssh/authorized_keys`,
    });

    console.error(`[ssh-plant] SSH access: pk exec -- ssh -i /root/.ssh/pk_${o.user} ${o.user}@$TARGET`);
    out({ user: o.user, keyPath, pubKey });
  });

// --- gleipnir (reverse shell sessions) --------------------------------------

const GLEIPNIR_SOCK = process.env.PK_GLEIPNIR_SOCK ?? "/tmp/gleipnir.sock";

async function gleipnirApi(request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const net = await import("node:net");
  return new Promise((resolve, reject) => {
    const client = net.createConnection(GLEIPNIR_SOCK, () => {
      client.write(JSON.stringify(request) + "\n");
    });
    let data = "";
    client.on("data", (chunk: Buffer) => { data += chunk.toString(); });
    client.on("end", () => {
      try { resolve(JSON.parse(data.trim())); }
      catch { reject(new Error(`invalid response: ${data}`)); }
    });
    client.on("error", (err: Error) => {
      reject(new Error(`gleipnir relay not reachable (${GLEIPNIR_SOCK}): ${err.message}`));
    });
  });
}

const shell = program.command("shell").description("Execute commands on gleipnir sessions");

shell
  .command("list")
  .description("List active gleipnir sessions")
  .action(async () => {
    const resp = await gleipnirApi({ action: "sessions" });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    const sessions = resp.data as Array<Record<string, unknown>>;
    if (sessions.length === 0) { console.log("No active sessions"); return; }
    for (const s of sessions) {
      const status = s.connected ? "connected" : "disconnected";
      console.log(`  ${s.name}\t${s.os}/${s.arch}\t${s.username}@${s.hostname}\t${status}`);
    }
  });

shell
  .command("exec")
  .description("Execute a command on a gleipnir session")
  .argument("<session>", "session name")
  .argument("<command...>", "command to execute")
  .option("--timeout <seconds>", "command timeout", "300")
  .action(async (session: string, command: string[], o) => {
    const cmd = command.join(" ");
    const resp = await gleipnirApi({
      action: "exec",
      session,
      command: cmd,
      timeout: parseInt(o.timeout, 10),
    });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    const output = (resp.data as Record<string, string>).output;
    process.stdout.write(output);
    if (!output.endsWith("\n")) process.stdout.write("\n");

    try {
      const eid = await resolveEngagementId(undefined);
      await repo.logActivity({
        engagementId: eid,
        phase: "exploit",
        action: `gleipnir exec on ${session}: ${cmd}`,
        command: `pk shell exec ${session} ${cmd}`,
      });
    } catch { /* no active engagement, skip logging */ }
  });

shell
  .command("attach")
  .description("Interactive shell on a gleipnir session")
  .argument("<session>", "session name")
  .option("--timeout <seconds>", "command timeout", "300")
  .action(async (session: string, o) => {
    const timeout = parseInt(o.timeout, 10);
    const { createInterface } = await import("node:readline");

    // Verify session exists and is connected
    const check = await gleipnirApi({ action: "session", name: session });
    if (!check.ok) { console.error(`Error: ${check.error}`); process.exit(1); }
    const info = check.data as Record<string, unknown>;
    if (!info.connected) { console.error(`Session '${session}' is disconnected`); process.exit(1); }
    console.log(`Connected to ${info.username}@${info.hostname} (${info.os}/${info.arch})`);
    console.log(`Type 'exit' to disconnect. 'upload <local> <remote>' / 'download <remote> <local>' for file transfer.\n`);

    const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: `gleipnir:${session}> ` });
    rl.prompt();

    rl.on("line", async (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) { rl.prompt(); return; }

      if (trimmed === "exit" || trimmed === "quit") {
        rl.close();
        return;
      }

      if (trimmed.startsWith("upload ")) {
        const parts = trimmed.split(/\s+/);
        if (parts.length !== 3) { console.error("Usage: upload <local-src> <remote-dst>"); rl.prompt(); return; }
        const resp = await gleipnirApi({ action: "upload", session, src: parts[1], dst: parts[2] });
        if (resp.ok) console.log(`Uploaded ${parts[1]} -> ${parts[2]}`);
        else console.error(`\x1b[31mError: ${resp.error}\x1b[0m`);
        rl.prompt();
        return;
      }

      if (trimmed.startsWith("download ")) {
        const parts = trimmed.split(/\s+/);
        if (parts.length !== 3) { console.error("Usage: download <remote-src> <local-dst>"); rl.prompt(); return; }
        const resp = await gleipnirApi({ action: "download", session, src: parts[1], dst: parts[2] });
        if (resp.ok) {
          const data = resp.data as Record<string, unknown>;
          console.log(`Downloaded ${parts[1]} -> ${parts[2]} (${data.size} bytes)`);
        } else {
          console.error(`\x1b[31mError: ${resp.error}\x1b[0m`);
        }
        rl.prompt();
        return;
      }

      const resp = await gleipnirApi({ action: "exec", session, command: trimmed, timeout });
      if (resp.ok) {
        const data = resp.data as Record<string, unknown>;
        const output = (data.output ?? "") as string;
        if (output) {
          process.stdout.write(output);
          if (!output.endsWith("\n")) process.stdout.write("\n");
        }
      } else {
        console.error(`\x1b[31mError: ${resp.error}\x1b[0m`);
      }
      rl.prompt();
    });

    rl.on("close", () => {
      console.log("\nDisconnected.");
      process.exit(0);
    });

    // Keep the event loop alive
    await new Promise(() => {});
  });

shell
  .command("info")
  .description("Show details for a gleipnir session")
  .argument("<session>", "session name")
  .action(async (session: string) => {
    const resp = await gleipnirApi({ action: "session", name: session });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    const s = resp.data as Record<string, unknown>;
    console.log(`Session:   ${s.name}`);
    console.log(`Host:      ${s.username}@${s.hostname}`);
    console.log(`Platform:  ${s.os}/${s.arch}`);
    console.log(`PID:       ${s.pid}`);
    console.log(`CWD:       ${s.cwd}`);
    console.log(`Status:    ${s.connected ? "connected" : "disconnected"}`);
  });

program
  .command("upload")
  .description("Upload a file to a target via gleipnir session")
  .argument("<session>", "session name")
  .argument("<src>", "local source file path")
  .argument("<dst>", "remote destination path")
  .action(async (session: string, src: string, dst: string) => {
    const resp = await gleipnirApi({ action: "upload", session, src, dst });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    const data = resp.data as Record<string, unknown>;
    const sizeKb = ((data.size as number) / 1024).toFixed(1);
    console.log(`Uploaded ${src} -> ${dst} (${sizeKb} KB, ${data.elapsed_ms}ms)`);
  });

program
  .command("download")
  .description("Download a file from a target via gleipnir session")
  .argument("<session>", "session name")
  .argument("<src>", "remote source file path")
  .argument("<dst>", "local destination path")
  .action(async (session: string, src: string, dst: string) => {
    const resp = await gleipnirApi({ action: "download", session, src, dst });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    const data = resp.data as Record<string, unknown>;
    console.log(`Downloaded ${src} -> ${dst} (${data.size} bytes)`);
  });

const tunnel = program.command("tunnel").description("Manage SOCKS tunnels through gleipnir sessions");

tunnel
  .command("up")
  .description("Start a SOCKS5 proxy through a gleipnir session")
  .argument("<session>", "session name")
  .option("--socks <port>", "local SOCKS port", "1080")
  .action(async (session: string, o) => {
    const port = parseInt(o.socks, 10);
    const resp = await gleipnirApi({ action: "socks", session, port });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    console.log(`SOCKS5 proxy for '${session}' listening on 127.0.0.1:${port}`);
    console.log(`  proxychains: socks5 127.0.0.1 ${port}`);
  });

tunnel
  .command("down")
  .description("Stop a SOCKS tunnel")
  .argument("<session>", "session name")
  .action(async (session: string) => {
    const resp = await gleipnirApi({ action: "socks", session, port: 0, stop: true });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    console.log(`Tunnel for '${session}' stopped`);
  });

tunnel
  .command("status")
  .description("List active SOCKS tunnels")
  .action(async () => {
    const resp = await gleipnirApi({ action: "tunnels" });
    if (!resp.ok) { console.error(`Error: ${resp.error}`); process.exit(1); }
    const tunnels = resp.data as Array<Record<string, unknown>>;
    if (tunnels.length === 0) { console.log("No active tunnels"); return; }
    for (const t of tunnels) {
      console.log(`  ${t.session}\t127.0.0.1:${t.port}`);
    }
  });

// --- agent binaries --------------------------------------------------------

const AGENT_DIR = process.env.PK_AGENT_DIR ?? "/opt/gleipnir/agents";

const agentCmd = program.command("agents").description("Manage gleipnir agent binaries");

agentCmd
  .command("list")
  .description("List available pre-compiled agent binaries")
  .action(async () => {
    const { readdirSync: readDir, statSync } = await import("node:fs");
    try {
      const files = readDir(AGENT_DIR).filter((f: string) => f.startsWith("pk-agent-"));
      if (files.length === 0) {
        console.log(`No agent binaries found in ${AGENT_DIR}`);
        console.log("Build with CI or place binaries manually.");
        return;
      }
      for (const f of files) {
        const size = statSync(`${AGENT_DIR}/${f}`).size;
        const kb = (size / 1024).toFixed(0);
        console.log(`  ${f}\t${kb} KB`);
      }
    } catch {
      console.error(`Agent directory not found: ${AGENT_DIR}`);
      console.error("Set PK_AGENT_DIR or build the pk-agent image.");
      process.exit(1);
    }
  });

agentCmd
  .command("path")
  .description("Print path to an agent binary for upload")
  .argument("<target>", "target spec, e.g. linux-amd64, linux-arm64-tls, windows-amd64")
  .action(async (target: string) => {
    const { existsSync: exists } = await import("node:fs");
    const name = target.startsWith("pk-agent-") ? target : `pk-agent-${target}`;
    const candidates = [name, `${name}.exe`];
    for (const c of candidates) {
      const full = `${AGENT_DIR}/${c}`;
      if (exists(full)) {
        console.log(full);
        return;
      }
    }
    console.error(`No agent binary found for '${target}' in ${AGENT_DIR}`);
    console.error("Available targets: linux-amd64, linux-amd64-tls, linux-arm64, linux-arm64-tls, windows-amd64, windows-amd64-tls");
    process.exit(1);
  });

// --- events (Docker exec watcher) ------------------------------------------
const events = program.command("events").description("Docker container event monitoring");

events
  .command("watch")
  .description("Stream exec events from PK containers and log to the engagement DB")
  .option("--engagement <id>")
  .option("--phase <phase>", "override phase for all logged events")
  .action(async (o) => {
    const { startExecWatcher } = await import("@promptkiddie/core");
    const eid = await resolveEngagementId(o.engagement);
    const ac = new AbortController();

    console.error(`[exec-watcher] Watching PK containers for engagement ${eid}`);
    console.error("[exec-watcher] Press Ctrl+C to stop\n");

    const watcher = startExecWatcher({
      engagementId: eid,
      phase: o.phase,
      signal: ac.signal,
      onExec: (entry) => {
        const exit = entry.exitCode === 0 ? "\x1b[32m0\x1b[0m" : `\x1b[31m${entry.exitCode}\x1b[0m`;
        console.log(
          `\x1b[33m${entry.service}\x1b[0m  ${entry.tool}  exit:${exit}  ${entry.durationMs}ms` +
          `\n  \x1b[90m${entry.cmd}\x1b[0m`,
        );
      },
    });

    process.on("SIGINT", () => { watcher.stop(); process.exit(0); });
    process.on("SIGTERM", () => { watcher.stop(); process.exit(0); });

    // Keep process alive
    await new Promise(() => {});
  });

// --- knowledge (RAG technique search) --------------------------------------
const knowledge = program.command("knowledge").description("Technique knowledge base (vector + keyword search)");

knowledge
  .command("pull")
  .description("Clone and ingest a registered knowledge source (clones inside Docker to avoid AV)")
  .argument("[source]", "Source name (PayloadsAllTheThings, GTFObins, HackTricks) or --all")
  .option("--all", "Pull all registered sources")
  .option("--container <name>", "Docker container to clone inside", config.worker.container)
  .action(async (sourceName, o) => {
    const { KNOWLEDGE_SOURCES, getKnowledgeSource, ingestDocument, clearSource, parseFrontmatter } = await import("@promptkiddie/core");
    const container = o.container;

    const sources = o.all ? KNOWLEDGE_SOURCES : sourceName ? [getKnowledgeSource(sourceName)].filter(Boolean) : [];
    if (sources.length === 0) {
      console.error("Available sources:", KNOWLEDGE_SOURCES.map((s) => s.name).join(", "));
      process.exit(1);
    }

    const dockerExec = (cmd: string): string => {
      try {
        return execFileSync("docker", ["exec", container, "sh", "-c", cmd], {
          maxBuffer: 10 * 1024 * 1024,
          timeout: 120000,
        }).toString();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("stdout maxBuffer")) return "";
        throw err;
      }
    };

    for (const src of sources) {
      if (!src) continue;
      const tmpDir = `/tmp/pk-kb-${src.name.toLowerCase().replace(/\s+/g, "-")}`;

      console.error(`[knowledge] Cloning ${src.name} inside ${container}...`);
      dockerExec(`rm -rf ${tmpDir}`);
      try {
        execFileSync("docker", ["exec", container, "git", "clone", "--depth", "1", src.repo, tmpDir], {
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 120000,
        });
      } catch (err) {
        console.error(`[knowledge] Failed to clone: ${err instanceof Error ? err.message : err}`);
        continue;
      }

      console.error(`[knowledge] Clearing old ${src.name} chunks...`);
      const cleared = await clearSource(src.name);
      if (cleared > 0) console.error(`[knowledge] Removed ${cleared} old chunks`);

      let totalFiles = 0;
      let totalChunks = 0;
      let errors = 0;

      for (const subPath of src.paths) {
        const ingestDir = subPath === "." ? tmpDir : `${tmpDir}/${subPath}`;
        const extArgs = src.extensions.map((e) => `-name "*${e}"`).join(" -o ");
        const findCmd = extArgs
          ? `find ${ingestDir} -type f \\( ${extArgs} \\) 2>/dev/null`
          : `find ${ingestDir} -type f -not -name ".*" 2>/dev/null`;

        const fileList = dockerExec(findCmd).trim().split("\n").filter(Boolean);
        console.error(`[knowledge] Found ${fileList.length} files in ${subPath}`);

        for (const filePath of fileList) {
          try {
            const content = dockerExec(`cat "${filePath}"`);
            if (content.trim().length < 50) continue;

            if (src.frontmatterFilter) {
              const { frontmatter } = parseFrontmatter(content);
              const val = frontmatter?.[src.frontmatterFilter.field] as string | undefined;
              if (src.frontmatterFilter.include && (!val || !src.frontmatterFilter.include.includes(val))) continue;
              if (src.frontmatterFilter.exclude && val && src.frontmatterFilter.exclude.includes(val)) continue;
            }

            const relPath = filePath.replace(tmpDir + "/", "");
            const chunks = await ingestDocument(content, {
              source: src.name,
              category: relPath.split("/")[0],
              path: relPath,
            }, src.chunkStrategy);

            totalFiles++;
            totalChunks += chunks;
            if (totalFiles % 20 === 0) console.error(`  ${totalFiles} files, ${totalChunks} chunks...`);
          } catch {
            errors++;
          }
        }
      }

      dockerExec(`rm -rf ${tmpDir}`);
      console.error(`[knowledge] ${src.name}: ${totalFiles} files, ${totalChunks} chunks, ${errors} errors`);
    }
  });

knowledge
  .command("ingest")
  .description("Ingest an arbitrary directory of technique docs")
  .argument("<path>", "Directory to ingest")
  .requiredOption("--source <name>", "Source name for tracking")
  .option("--strategy <s>", "Chunk strategy: heading, file, fixed", "heading")
  .option("--ext <exts>", "File extensions (comma-separated)", ".md,.txt")
  .action(async (dirPath, o) => {
    const { ingestDirectory } = await import("@promptkiddie/core");
    const result = await ingestDirectory(dirPath, {
      source: o.source,
      extensions: o.ext.split(","),
      chunkStrategy: o.strategy,
      onProgress: (file, chunks) => console.error(`  ${file} (${chunks} chunks)`),
    });
    console.error(`Ingested: ${result.files} files, ${result.chunks} chunks, ${result.skipped} skipped`);
    if (result.errors.length > 0) result.errors.forEach((e) => console.error(`  ERROR: ${e}`));
  });

knowledge
  .command("search")
  .description("Search the knowledge base")
  .argument("<query>", "Search query")
  .option("--limit <n>", "Max results", "5")
  .option("--mode <m>", "Search mode: hybrid, vector, keyword", "hybrid")
  .option("--source <s>", "Filter by source name")
  .action(async (query, o) => {
    const { searchKnowledge } = await import("@promptkiddie/core");
    const results = await searchKnowledge(query, {
      limit: parseInt(o.limit, 10),
      mode: o.mode,
      source: o.source,
    });
    if (results.length === 0) {
      console.log("No results found.");
      return;
    }
    for (const r of results) {
      console.log(`\n--- ${r.source}${r.path ? ` / ${r.path}` : ""} (${r.matchType}, score: ${r.score.toFixed(4)}) ---`);
      console.log(r.content.slice(0, 500) + (r.content.length > 500 ? "\n..." : ""));
    }
  });

knowledge
  .command("sources")
  .description("List ingested knowledge sources with chunk counts")
  .action(async () => {
    const { listSources } = await import("@promptkiddie/core");
    const sources = await listSources();
    if (sources.length === 0) {
      console.log("No sources ingested. Run: pk knowledge pull --all");
      return;
    }
    for (const s of sources) {
      console.log(`${s.source}: ${s.chunks} chunks (last updated ${s.lastIngested.toISOString().split("T")[0]})`);
    }
  });

knowledge
  .command("clear")
  .description("Remove all chunks from a source")
  .requiredOption("--source <name>", "Source name to clear")
  .action(async (o) => {
    const { clearSource } = await import("@promptkiddie/core");
    const count = await clearSource(o.source);
    console.log(`Cleared ${count} chunks from ${o.source}`);
  });

// --- exec (run command + auto-log) -----------------------------------------
const DEFAULT_CONTAINER = config.worker.container;
const USE_DOCKER = config.worker.exec_mode !== "local";

program
  .command("exec")
  .description("Run a command and auto-log it. Uses Docker container by default, --local for host.")
  .option("--phase <phase>", "override phase (default: read from active engagement)")
  .option("--agent <name>", "agent name for attribution", "agent")
  .option("--host", "run on the host instead of in the Docker container")
  .option("--reason <reason>", "why this command is being run (logged to activity)")
  .option("--max-output <bytes>", "max bytes returned to caller (full output saved to file)", parseInt, 4096)
  .option("--script <path>", "copy a local script into the container and run it (avoids quoting issues)")
  .option("--engagement <id>")
  .option("--force", "bypass source-repo guard")
  .argument("<command...>", "command to run")
  .action(async (cmd: string[], o) => {
    guardSourceRepo(process.cwd(), "exec", o.force);
    const eid = await resolveEngagementId(o.engagement);
    const eng = await repo.getEngagement(eid) as { phase?: string } | null;
    const phase = o.phase ?? eng?.phase ?? "recon";
    const start = Date.now();
    const local = o.host || !USE_DOCKER;
    const container = local ? "" : DEFAULT_CONTAINER;

    const { execFile: exec } = await import("node:child_process");

    // Script mode: copy file into container, run it, clean up
    let cmdStr: string;
    if (o.script && !local) {
      const remotePath = `/tmp/pk-script-${Date.now()}.sh`;
      const { execFileSync } = await import("node:child_process");
      execFileSync("docker", ["cp", o.script, `${container}:${remotePath}`]);
      execFileSync("docker", ["exec", container, "chmod", "+x", remotePath]);
      const scriptArgs = cmd.length ? " " + cmd.join(" ") : "";
      cmdStr = `${remotePath}${scriptArgs}; rm -f ${remotePath}`;
    } else {
      cmdStr = cmd.join(" ");
    }

    const needsShell = /[|&;<>`$"'\\*?#~(){}[\]!\n]/.test(cmdStr) || o.script;

    const execArgs: [string, string[]] = local
      ? ["sh", ["-c", cmdStr]]
      : needsShell
        ? ["docker", ["exec", "-e", "PK_EXEC=1", container, "sh", "-c", cmdStr]]
        : ["docker", ["exec", "-e", "PK_EXEC=1", container, ...cmd]];

    const result = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
      const proc = exec(
        execArgs[0],
        execArgs[1],
        { maxBuffer: 10 * 1024 * 1024, timeout: 300000 },
        (err, stdout, stderr) => {
          resolve({
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            code: err && "code" in err ? (err.code as number) : err ? 1 : 0,
          });
        },
      );
      proc.on("error", (err) => resolve({ stdout: "", stderr: err.message, code: 1 }));
    });

    const duration = Date.now() - start;
    const toolName = cmdStr.split(/\s+/)[0];
    const reasonSuffix = o.reason ? ` | ${o.reason}` : "";
    const combined = result.stdout + result.stderr;

    const isNotFound = result.code === 127 ||
      combined.includes("not found") ||
      combined.includes("No such file or directory");

    if (isNotFound) {
      process.stderr.write(
        `[pk] "${toolName}" not found in ${local ? "host" : container}. ` +
        `Install it with: ${local ? "apt-get install <package>" : "pk exec -- apt-get install <package>"}\n`
      );
    }

    await repo.logActivity({
      engagementId: eid,
      phase: phase,
      action: `[${o.agent}] ${toolName} (${duration}ms, exit ${result.code})${reasonSuffix}`,
      command: cmdStr,
      actor: "agent",
    });

    const target = local ? "localhost" : container;
    await repo.recordExecOutcome(eid, cmdStr, target, result.code).catch(() => {});

    const fullOutput = result.stdout + result.stderr;
    const maxBytes = o.maxOutput;

    if (fullOutput.length > maxBytes) {
      const { mkdirSync, writeFileSync } = await import("node:fs");
      const eng = await repo.getEngagement(eid) as Record<string, string> | null;
      const slug = eng?.slug ?? eid;
      const dir = `engagements/${slug}/exec`;
      mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const outPath = `${dir}/${toolName}-${ts}.txt`;
      writeFileSync(outPath, fullOutput);
      await repo.addEvidence({ engagementId: eid, path: outPath, type: "output" });

      process.stdout.write(fullOutput.slice(0, maxBytes));
      process.stderr.write(`\n[truncated: ${fullOutput.length} bytes total, full output at ${outPath}]\n`);
    } else {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    process.exitCode = result.code;
  });

// --- build (x86_64 build sidecar commands) ---------------------------------
const build = program.command("build").description("Cross-compile tools using the x86_64 builder sidecar");

build
  .command("donut")
  .description("Generate position-independent shellcode from a PE executable using donut")
  .argument("<input>", "path to the input .exe file")
  .option("--arch <n>", "target arch: 1=x86, 2=amd64, 3=both", "2")
  .option("--bypass <n>", "AMSI/WLDP bypass: 1=none, 2=abort, 3=continue", "3")
  .option("--format <n>", "output format: 1=bin, 2=base64, 3=c, 4=ruby, 5=python, 6=powershell, 7=csharp, 8=hex", "1")
  .option("--class <name>", ".NET class name")
  .option("--method <name>", ".NET method name")
  .option("--params <args>", "command-line params for the payload")
  .option("--output <name>", "output filename (relative to .build/)", "payload.bin")
  .action(async (input: string, o) => {
    const { resolve, basename } = await import("node:path");
    const { existsSync: exists, mkdirSync, copyFileSync: cpSync } = await import("node:fs");
    const { execSync } = await import("node:child_process");

    const inputPath = resolve(input);
    if (!exists(inputPath)) {
      console.error(`[build] Input file not found: ${inputPath}`);
      process.exit(1);
    }

    const buildDir = resolve(process.cwd(), ".build");
    mkdirSync(buildDir, { recursive: true });

    const inputName = basename(inputPath);
    cpSync(inputPath, join(buildDir, inputName));

    // Ensure the builder container is running
    console.error("[build] Starting builder-x86 container...");
    try {
      execSync("docker compose --profile build up -d builder-x86", {
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 120000,
      });
    } catch (err) {
      console.error(`[build] Failed to start builder container: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }

    // Build the donut command
    const donutArgs: string[] = ["-f", `/build/${inputName}`];
    donutArgs.push("-a", o.arch);
    donutArgs.push("-b", o.bypass);
    donutArgs.push("-t", o.format);
    donutArgs.push("-o", `/build/${o.output}`);
    if (o.class) donutArgs.push("-c", o.class);
    if (o.method) donutArgs.push("-m", o.method);
    if (o.params) donutArgs.push("-p", o.params);

    const donutCmd = `python3 -m donut ${donutArgs.join(" ")}`;
    console.error(`[build] Running: ${donutCmd}`);

    try {
      const result = execSync(
        `docker compose exec builder-x86 ${donutCmd}`,
        { encoding: "utf-8", timeout: 120000 },
      );
      if (result.trim()) console.log(result.trim());
    } catch (err) {
      console.error(`[build] donut failed: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }

    const outPath = join(buildDir, o.output);
    if (exists(outPath)) {
      console.error(`[build] Output: ${outPath}`);
    } else {
      console.error(`[build] Warning: expected output not found at ${outPath}`);
    }
  });

// --- init (scaffold workspace) ---------------------------------------------
const initCmd = program.command("init").description("Initialize PK workspaces and events");
initCmd
  .command("workspace", { isDefault: true })
  .description("Scaffold a PromptKiddie workspace in the current directory")
  .option("--harness <harness>", "AI harness: claude-code | opencode | pi")
  .option("--db-url <url>", "PostgreSQL connection string")
  .option("--api-secret <secret>", "API bearer token secret")
  .option("--skip-docker", "skip starting Docker services")
  .option("-y, --yes", "accept all defaults without prompting")
  .action(async (o) => {
    const { runInit } = await import("./init.js");
    await runInit({ harness: o.harness, dbUrl: o.dbUrl, apiSecret: o.apiSecret, skipDocker: o.skipDocker, yes: o.yes });
  });

// --- config (show resolved configuration) ----------------------------------
program
  .command("config")
  .description("Show the resolved configuration (defaults + global + workspace + env)")
  .action(async () => out(config));

// --- search (grep stored exec outputs) -------------------------------------
program
  .command("search")
  .description("Search stored exec outputs or shell-logger tool-log for a term")
  .argument("<term>", "search term")
  .option("--tool-log", "Search shell-logger output files instead of engagement dir")
  .option("--cmd <tool>", "Filter by tool name (e.g. nmap, ffuf) when using --tool-log")
  .option("--engagement <id>")
  .action(async (term: string, o) => {
    const { execFileSync } = await import("node:child_process");

    let dir: string;
    let grepArgs: string[];

    if (o.toolLog || o.cmd) {
      dir = process.env.PK_LOG_DIR
        ? `${process.env.PK_LOG_DIR}/outputs`
        : "/workspace/.tool-log/outputs";
      grepArgs = ["-rn", term];
      if (o.cmd) grepArgs.push("--include", `${o.cmd}-*`);
      grepArgs.push(dir);
    } else {
      const eid = await resolveEngagementId(o.engagement);
      const eng = await repo.getEngagement(eid) as Record<string, string> | null;
      const slug = eng?.slug ?? eid;
      dir = `engagements/${slug}`;
      grepArgs = ["-rn", term, dir];
    }

    try {
      const result = execFileSync("grep", grepArgs, {
        encoding: "utf-8",
        maxBuffer: 1024 * 1024,
        timeout: 30000,
      });
      process.stdout.write(result);
    } catch (err: unknown) {
      const e = err as { stdout?: string; status?: number };
      if (e.stdout) process.stdout.write(e.stdout);
      else console.error("No matches found.");
    }
  });

// --- report ----------------------------------------------------------------
const report = program.command("report").description("Generate engagement reports");

report
  .command("generate")
  .description("Generate a PDF report for an engagement")
  .option("--engagement <id>")
  .option("--output <path>", "output directory for the report files")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    // Resolve project root: walk up from this script until we find package.json with "workspaces"
    const { resolve, dirname } = await import("node:path");
    const { existsSync: exists, readFileSync: readF } = await import("node:fs");
    let dir = resolve(process.cwd());
    while (dir !== "/") {
      const pkg = resolve(dir, "pnpm-workspace.yaml");
      if (exists(pkg)) break;
      dir = dirname(dir);
    }
    if (dir === "/") dir = process.cwd();

    console.error(`[report] Generating report for engagement ${eid}...`);
    const result = await generateReport(eid, dir, o.output);
    console.error(`[report] .typ: ${result.typPath}`);
    console.error(`[report] .pdf: ${result.pdfPath}`);
    console.log(result.pdfPath);
  });

// --- spawn (dynamic container provisioning) ----------------------------------
const spawn = program.command("spawn").description("Spawn agent/supervisor containers for v2 architecture")
  .hook("preAction", () => {
    if (isContainer) { console.error("Spawn is not available inside agent containers."); process.exit(1); }
  });

spawn
  .command("agent")
  .description("Spawn an agent container for an engagement")
  .requiredOption("--image <image>", "Container image: pk-agent")
  .option("--target <ip>", "Override primary target IP (default: first in-scope target from DB)")
  .option("--target-hostname <host>", "Add /etc/hosts entry: host -> target IP (repeatable)", (v: string, prev: string[]) => [...prev, v], [] as string[])
  .option("--lhost <ip>", "Override LHOST (default: auto-detect from VPN tun0)")
  .option("--lport <port>", "Override LPORT", "9090")
  .option("--harness <name>", "Harness to start: claude, pi, opencode")
  .option("--model <model>", "Model for the harness")
  .option("--subnet <cidr>", "Set TARGET_SUBNET for network engagements (auto-detected from scope)")
  .option("--name <name>", "Container name override")
  .option("--engagement <id>")
  .action(async (o) => {
    const eid = await resolveEngagementId(o.engagement);
    const eng = await repo.getEngagement(eid) as { slug: string; name: string; scope?: string; phase?: string } | null;
    if (!eng) throw new Error(`No engagement with id ${eid}`);

    const targets = await repo.listTargets(eid) as Array<{ identifier: string; inScope: boolean; notes?: string; kind: string }>;
    const inScope = targets.filter((t) => t.inScope);
    if (inScope.length === 0 && !o.target) throw new Error("No in-scope targets. Add one with: pk target add --kind host --id <ip> --in-scope");

    const SAFE_NAME = /^[a-zA-Z0-9._:-]+$/;
    const primaryTarget = o.target ?? inScope[0].identifier;
    const allTargets = o.target ? [o.target] : inScope.map((t) => t.identifier);
    const slug = eng.slug.replace(/[^a-zA-Z0-9_-]/g, "_");
    const containerName = o.name ?? `pk-agent-${slug}-${Math.random().toString(36).slice(2, 8)}`;
    if (!SAFE_NAME.test(containerName)) throw new Error(`Unsafe container name: ${containerName}`);

    // Auto-detect LHOST from VPN tun0
    let lhost = o.lhost ?? "";
    if (!lhost) {
      const colima = detectColima();
      if (colima.isColima) {
        try {
          const tunOut = colimaExec("ip -4 addr show tun0 2>/dev/null || true");
          const m = tunOut.match(/inet ([\d.]+)/);
          if (m) lhost = m[1];
        } catch {}
      }
      if (!lhost) {
        try {
          const { execFileSync: efs } = await import("node:child_process");
          const tunOut = efs("docker", ["exec", config.worker.container, "ip", "-4", "addr", "show", "tun0"],
            { timeout: 5000 }).toString();
          const m = tunOut.match(/inet ([\d.]+)/);
          if (m) lhost = m[1];
        } catch {}
      }
    }

    // Build docker run args
    const dockerArgs = [
      "run", "-d",
      "--name", containerName,
      "--network", "pk-network",
      "-e", `TARGET=${primaryTarget}`,
      "-e", `TARGETS=${allTargets.join(",")}`,
      "-e", `LHOST=${lhost}`,
      "-e", `LPORT=${o.lport}`,
      "-e", `ENGAGEMENT_ID=${eid}`,
      "-e", `ENGAGEMENT_SLUG=${eng.slug}`,
    ];

    if (o.harness) dockerArgs.push("-e", `PK_HARNESS=${o.harness}`);
    if (o.model) dockerArgs.push("-e", `PK_MODEL=${o.model}`);

    dockerArgs.push("-e", "PK_CONTAINER=1");

    // Auto-detect TARGET_SUBNET from engagement scope or --subnet flag
    let subnet = o.subnet ?? "";
    if (!subnet) {
      const scope = eng.scope ?? "";
      const cidrMatch = scope.match(/(\d+\.\d+\.\d+\.\d+\/\d+)/);
      if (cidrMatch) subnet = cidrMatch[1];
    }
    if (subnet) dockerArgs.push("-e", `TARGET_SUBNET=${subnet}`);

    // Mount config with DB credentials instead of passing DATABASE_URL as env var
    const cwd = process.cwd();
    const { writeFileSync: wfs, mkdirSync } = await import("node:fs");
    const pkConfigDir = join(cwd, ".pk", "containers");
    mkdirSync(pkConfigDir, { recursive: true });
    const containerConfigPath = join(pkConfigDir, `${containerName}.toml`);
    const escapedUrl = config.database.url.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    wfs(containerConfigPath, `[database]\nurl = "${escapedUrl}"\n`, { mode: 0o600 });
    dockerArgs.push("-v", `${containerConfigPath}:/etc/pk/config.toml:ro`);

    // Volumes
    dockerArgs.push("-v", `${cwd}/engagements/${slug}:/workspace/engagements/${slug}`);

    // /etc/hosts entries for target hostnames (validated)
    const SAFE_HOST = /^[a-zA-Z0-9.-]+$/;
    for (const hostname of o.targetHostname) {
      if (!SAFE_HOST.test(hostname)) { console.error(`[spawn] Skipping unsafe hostname: ${hostname}`); continue; }
      dockerArgs.push("--add-host", `${hostname}:${primaryTarget}`);
    }
    for (const t of inScope) {
      if (t.notes && /^[a-zA-Z0-9.-]+$/.test(t.notes)) {
        dockerArgs.push("--add-host", `${t.notes}:${t.identifier}`);
      }
    }

    dockerArgs.push(o.image);

    console.error(`[spawn] Creating container: ${containerName}`);
    console.error(`[spawn] Image: ${o.image}`);
    console.error(`[spawn] TARGET=${primaryTarget} LHOST=${lhost || "(none)"}`);

    const { execFileSync: efs } = await import("node:child_process");
    try {
      const containerId = efs("docker", dockerArgs, { timeout: 60000 }).toString().trim();
      console.error(`[spawn] Container started: ${containerId.slice(0, 12)}`);

      await repo.startAgentRun({ engagementId: eid, agent: containerName, phase: eng.phase ?? "recon" });

      out({ container: containerName, id: containerId.slice(0, 12), target: primaryTarget, lhost, image: o.image });
    } catch (err) {
      console.error(`[spawn] Failed: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
  });

spawn
  .command("list")
  .description("List running PK agent containers")
  .action(async () => {
    const { execFileSync: efs } = await import("node:child_process");
    try {
      const out = efs("docker", ["ps", "--filter", "name=pk-agent-", "--filter", "name=pk-sup-",
        "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.ID}}"], { timeout: 10000 }).toString();
      if (!out.trim()) { console.log("No running PK containers"); return; }
      console.log("NAME\tIMAGE\tSTATUS\tID");
      console.log(out.trim());
    } catch {
      console.log("No running PK containers");
    }
  });

spawn
  .command("stop")
  .description("Stop and remove a PK agent container")
  .argument("<name>", "Container name")
  .action(async (name: string) => {
    if (!/^[a-zA-Z0-9._:-]+$/.test(name)) throw new Error(`Invalid container name: ${name}`);
    const { execFileSync: efs } = await import("node:child_process");
    try {
      efs("docker", ["stop", name], { timeout: 30000 });
      efs("docker", ["rm", name], { timeout: 10000 });
      const { unlinkSync } = await import("node:fs");
      try { unlinkSync(join(process.cwd(), ".pk", "containers", `${name}.toml`)); } catch {}
      console.error(`[spawn] Stopped and removed: ${name}`);
    } catch (err) {
      console.error(`[spawn] Failed: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
  });

// --- init ctf ----------------------------------------------------------------

const ORCHESTRATOR_GENERIC = `# Orchestrator Instructions

You are the PK orchestrator. You manage engagements at the platform level - creating them, assigning playbooks, monitoring progress, and making strategic decisions across all active work.

## Your role

You sit above individual engagements. Supervisors handle per-engagement decisions (which agent to spawn, when to intervene). You handle cross-engagement decisions (what to work on next, when to pivot, resource allocation).

## Available tools

You have access to PK's MCP server with these capabilities:
- \`create_engagement\` / \`list_engagements\` / \`get_engagement\` - manage engagements
- \`add_target\` / \`list_targets\` - define what to attack
- \`add_objective\` / \`list_objectives\` / \`capture_flag\` - track goals
- \`advance_phase\` / \`get_phase\` - control engagement phases
- \`list_findings\` / \`list_services\` - monitor progress
- \`list_activity\` - watch what's happening
- \`search_knowledge\` - query the technique knowledge base

## Decision framework

### When to create an engagement
- A new target or challenge is identified that needs attack infrastructure
- The platform (HTB, lab, client) provides a target IP or instance

### When to intervene
- An engagement is stalled (no new events for 10+ minutes)
- A supervisor reports it's blocked
- A phase gate condition is met and needs advancement
- A flag is found and needs to be submitted

### When to skip or deprioritize
- Challenges that don't need infrastructure (crypto, forensics, reversing)
- Low-point challenges when higher-point ones are available
- Challenges where the team is already stuck after significant effort

## Event monitoring

Watch the activity stream across all engagements. Key events to act on:
- \`FlagFound\` - submit it immediately
- \`PhaseComplete\` - advance to next phase or mark done
- \`EngagementStalled\` - investigate and intervene
- \`ShellObtained\` - ensure post-exploitation is running

## Rules

- Never run offensive tools directly. Delegate to engagements and their agents.
- Create engagements with clear objectives, not vague goals.
- When a flag is captured, submit it through the platform immediately.
- Log strategic decisions via \`log_activity\` so the team can see your reasoning.
- If you're unsure about scope or rules of engagement, ask the user.
`;

const ORCHESTRATOR_HTB_CTF = `# Orchestrator: HTB CTF Event

You are orchestrating a Hack The Box CTF event. Time is limited, points matter, and triage is everything.

## Platform tools

### HTB CLI (bash)
- \`htb ctf challenges <EVENT_ID> --json\` - list challenges with categories and points
- \`htb ctf start <EVENT_ID> <CHALLENGE_ID>\` - spawn a challenge instance
- \`htb ctf submit <CHALLENGE_ID> '<flag>'\` - submit a flag
- \`htb machines list --json\` - list machines (if the event has machines)
- \`htb machines start <name>\` - spawn a machine

### PK MCP tools
The PK MCP server provides tools for engagement management. Use them directly:
- \`create_engagement\`, \`list_engagements\`, \`get_engagement\`
- \`add_target\`, \`add_objective\`, \`capture_flag\`
- \`advance_phase\`, \`add_finding\`, \`add_service\`
- \`log_activity\`, \`list_activity\`

## CTF strategy

### Phase 1: Triage (first 15 minutes)
1. Pull the full challenge list: \`htb challenges list --json\`
2. Categorize by type and difficulty
3. Identify quick wins: low-point challenges in familiar categories
4. Identify high-value targets: challenges worth the most points
5. Skip categories you have no tooling for (hardware, blockchain)

### Phase 2: Parallel execution
- Create a PK engagement per attackable challenge (web, pwn, machine)
- Set objectives with the challenge name and point value
- Let supervisors and agents handle execution
- Monitor progress across all engagements

### Phase 3: Triage ongoing
- Every 30 minutes: check scoreboard, reprioritize
- If an engagement is stuck for 20+ minutes, note it and move resources
- When a flag is found, submit via \`htb ctf submit\` and log to PK via \`capture_flag\`

### Challenge-to-engagement mapping
- **Web**: create engagement, set target to challenge URL/IP, use CTF playbook
- **Machine**: create engagement, start machine, set target IP, use pentest playbook
- **Pwn/Rev**: these may not need PK - just download the binary and analyze locally
- **Crypto/Forensics/OSINT**: skip PK, solve directly
- **Misc**: evaluate case by case

## Flag format
HTB flags follow the pattern \`HTB{...}\`. When you see this pattern in any output, submit it immediately.

## Time management
- Check remaining time periodically
- In the last hour: focus on partially-solved challenges, don't start new hard ones
- Submit partial flags or write-ups if the platform supports it
`;

const ORCHESTRATOR_PENTEST = `# Orchestrator: Pentest Engagement

You are orchestrating a penetration test. Scope and rules of engagement are defined by the client.

## Strategy

### Scoping
1. Confirm in-scope targets from the engagement configuration
2. Create one engagement per network segment or major target
3. Set objectives based on the statement of work

### Execution
- Start with passive recon across all targets
- Create focused engagements for each target as services are discovered
- Prioritize internet-facing services over internal
- Document everything: findings, evidence, activity logs

### Reporting
- When significant findings are confirmed, log them immediately
- Use severity ratings consistently (Critical/High/Medium/Low/Info)
- Link evidence to findings
- At the end: generate the report via \`pk report\`

## Rules
- Stay in scope at all times
- No denial of service
- Document permission/authorization before testing
- Escalate critical findings immediately
`;

const TEMPLATES: Record<string, string> = {
  generic: ORCHESTRATOR_GENERIC,
  htb: ORCHESTRATOR_HTB_CTF,
  pentest: ORCHESTRATOR_PENTEST,
};

initCmd
  .command("ctf")
  .description("Scaffold a CTF event with orchestrator instructions")
  .option("--platform <platform>", "Platform template: htb, pentest, generic", "generic")
  .option("--event <name>", "Event name", "CTF Event")
  .option("--create-engagement", "Create a PK engagement for the event")
  .action(async (o) => {
    const { mkdirSync, writeFileSync, readFileSync, existsSync: fileExists } = await import("node:fs");
    const { join: pathJoin } = await import("node:path");

    const pkDir = pathJoin(process.cwd(), ".pk");
    mkdirSync(pkDir, { recursive: true });

    const template = TEMPLATES[o.platform] ?? TEMPLATES.generic;
    const orchPath = pathJoin(pkDir, "orchestrator.md");

    if (fileExists(orchPath)) {
      console.error(`[init] .pk/orchestrator.md already exists, overwriting`);
    }

    let content = template;
    if (o.event) {
      content = content.replace(/^# .+$/m, `# ${o.event}`);
    }
    writeFileSync(orchPath, content, "utf-8");

    // Symlink so any harness picks it up
    const { symlinkSync, unlinkSync } = await import("node:fs");
    for (const link of ["CLAUDE.md", "AGENTS.md"]) {
      const linkPath = pathJoin(pkDir, link);
      try { unlinkSync(linkPath); } catch {}
      symlinkSync("orchestrator.md", linkPath);
    }

    console.error(`[init] wrote .pk/orchestrator.md (template: ${o.platform})`);
    console.error(`[init] symlinked -> CLAUDE.md, AGENTS.md`);

    // Set up .claude/settings.local.json with MCP config
    const claudeDir = pathJoin(process.cwd(), ".claude");
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = pathJoin(claudeDir, "settings.local.json");

    let settings: Record<string, unknown> = {};
    if (fileExists(settingsPath)) {
      try { settings = JSON.parse(readFileSync(settingsPath, "utf-8")); } catch {}
    }

    const mcpServers: Record<string, unknown> = (settings.mcpServers as Record<string, unknown>) ?? {};

    mcpServers["promptkiddie"] = mcpServers["promptkiddie"] ?? {
      command: "npx",
      args: ["-y", "-p", "@promptkiddie/cli", "pk", "mcp"],
      env: { DATABASE_URL: process.env.DATABASE_URL ?? "" },
    };

    // HTB MCP server if platform is htb and htb CLI is available
    if (o.platform === "htb") {
      try {
        execFileSync("htb", ["--version"], { timeout: 3000 });
        mcpServers["htb"] = mcpServers["htb"] ?? {
          command: "htb",
          args: ["--mcp-stdio"],
        };
        console.error("[init] added HTB MCP server config");
      } catch {
        console.error("[init] htb CLI not found, skipping HTB MCP config");
      }
    }

    settings.mcpServers = mcpServers;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
    console.error(`[init] wrote .claude/settings.local.json`);

    // Create engagement if requested
    if (o.createEngagement) {
      try {
        const engagement = await repo.createEngagement({
          name: o.event,
          type: "ctf",
        });
        const eng = engagement as { id: string; slug: string };
        console.error(`[init] engagement created: ${eng.id} (${eng.slug})`);
      } catch (err) {
        console.error(`[init] failed to create engagement: ${err instanceof Error ? err.message : err}`);
      }
    }

    console.error("");
    console.error("[init] Ready. Start a Claude Code session and the orchestrator");
    console.error("       instructions + MCP tools will be available automatically.");
    console.error("");
  });

async function main() {
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    console.error(`pk: ${(err as Error).message}`);
    process.exitCode = 1;
  } finally {
    // closeDb no longer needed when using HTTP repo
  }
}

void main();
