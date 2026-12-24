import { describe, it, expect } from "vitest";
import { createMockContext } from "../sdk.js";
import { ARTEX_PLAYBOOK, parsePlannerOutput } from "../actions/artex.js";

function action(name: string) {
  const a = ARTEX_PLAYBOOK.actions.find((x) => x.name === name);
  if (!a) throw new Error(`action ${name} not found`);
  return a;
}

describe("parsePlannerOutput", () => {
  it("parses a clean intents array", () => {
    const out = parsePlannerOutput('{"intents":[{"id":"a","goal":"scan ports","rationale":"start"}]}');
    expect(out.verdict).toBeUndefined();
    expect(out.intents).toEqual([{ id: "a", goal: "scan ports", rationale: "start" }]);
  });

  it("extracts JSON wrapped in prose", () => {
    const out = parsePlannerOutput('Here is my plan:\n{"intents":[{"id":"x","goal":"enum smb"}]}\nThanks.');
    expect(out.intents).toHaveLength(1);
    expect(out.intents[0].goal).toBe("enum smb");
  });

  it("reads a proven verdict", () => {
    const out = parsePlannerOutput('{"verdict":"proven","intents":[]}');
    expect(out.verdict).toBe("proven");
    expect(out.intents).toHaveLength(0);
  });

  it("returns no intents for garbage", () => {
    expect(parsePlannerOutput("not json at all").intents).toHaveLength(0);
    expect(parsePlannerOutput("").intents).toHaveLength(0);
  });

  it("drops intents without a goal and synthesizes missing ids", () => {
    const out = parsePlannerOutput('{"intents":[{"goal":"has goal"},{"id":"nope"}]}');
    expect(out.intents).toHaveLength(1);
    expect(out.intents[0].goal).toBe("has goal");
    expect(out.intents[0].id).toMatch(/^intent-/);
  });

  it("caps intents per round at 6", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `i${i}`, goal: `g${i}` }));
    const out = parsePlannerOutput(JSON.stringify({ intents: many }));
    expect(out.intents).toHaveLength(6);
  });
});

describe("artex_seed", () => {
  it("emits one IntentQueued at round 0 on engagement start", async () => {
    const ctx = createMockContext({ target: "10.0.0.5", event: { type: "EngagementStarted", payload: {} } });
    await action("artex_seed").run!(ctx);
    expect(ctx.emitted).toHaveLength(1);
    expect(ctx.emitted[0].type).toBe("IntentQueued");
    expect(ctx.emitted[0].payload.round).toBe(0);
    expect(String(ctx.emitted[0].payload.goal)).toContain("10.0.0.5");
  });
});

describe("artex_planner", () => {
  it("forces GoalExhausted at the round cap without calling the LLM", async () => {
    const ctx = createMockContext({ event: { type: "StallDetected", payload: { round: 12 } } });
    await action("artex_planner").run!(ctx);
    expect(ctx.llmCalls).toHaveLength(0);
    expect(ctx.emitted).toHaveLength(1);
    expect(ctx.emitted[0].type).toBe("GoalExhausted");
  });

  it("exhausts when the planner proposes nothing parseable", async () => {
    const ctx = createMockContext({ event: { type: "StallDetected", payload: { round: 0 } } });
    await action("artex_planner").run!(ctx); // mock spawnLlm returns unparseable text
    expect(ctx.llmCalls).toHaveLength(1);
    expect(ctx.emitted.map((e) => e.type)).toEqual(["GoalExhausted"]);
  });

  it("dispatches intents at round+1 when the planner returns them", async () => {
    const ctx = createMockContext({ event: { type: "StallDetected", payload: { round: 2 } } });
    ctx.spawnLlm = async () => '{"intents":[{"id":"a","goal":"g1"},{"id":"b","goal":"g2"}]}';
    await action("artex_planner").run!(ctx);
    expect(ctx.emitted).toHaveLength(2);
    expect(ctx.emitted.every((e) => e.type === "IntentQueued")).toBe(true);
    expect(ctx.emitted[0].payload.round).toBe(3);
    expect(ctx.emitted.map((e) => e.payload.id)).toEqual(["a", "b"]);
  });

  it("emits GoalProven on a proven verdict", async () => {
    const ctx = createMockContext({ event: { type: "StallDetected", payload: { round: 1 } } });
    ctx.spawnLlm = async () => '{"verdict":"proven","intents":[]}';
    await action("artex_planner").run!(ctx);
    expect(ctx.emitted.map((e) => e.type)).toEqual(["GoalProven"]);
  });
});

describe("artex_worker", () => {
  it("is a prompt-only agent action so the daemon spawns it", () => {
    const w = action("artex_worker");
    expect(w.prompt).toBeTruthy();
    expect(w.run).toBeUndefined();
  });

  it("triggers on IntentQueued and carries the intent goal/id into the prompt", () => {
    const w = action("artex_worker");
    expect(w.on({ id: "e", type: "IntentQueued", payload: {}, source: "t", engagementId: "t", createdAt: new Date() })).toBe(true);
    expect(w.prompt).toContain("{goal}");
    expect(w.prompt).toContain("{id}");
  });
});

describe("artex_verdict", () => {
  it("logs and records a positive discovery on GoalProven", async () => {
    const ctx = createMockContext({ event: { type: "GoalProven", payload: { round: 4 } } });
    await action("artex_verdict").run!(ctx);
    expect(ctx.discoveries[0].type).toBe("positive");
    expect(ctx.logs.join(" ")).toContain("PROVEN");
  });

  it("records a negative discovery on GoalExhausted", async () => {
    const ctx = createMockContext({ event: { type: "GoalExhausted", payload: { round: 9, reason: "cap" } } });
    await action("artex_verdict").run!(ctx);
    expect(ctx.discoveries[0].type).toBe("negative");
  });
});

describe("ctx.queueIntent (dedup ledger)", () => {
  it("dedups on the normalized goal and emits IntentQueued only once", async () => {
    const ctx = createMockContext({ target: "10.0.0.9" });
    expect(await ctx.queueIntent("Enumerate  SMB ")).toBe(true);
    expect(await ctx.queueIntent("enumerate smb")).toBe(false);
    expect(ctx.queuedIntents).toHaveLength(1);
    expect(ctx.emitted.filter((e) => e.type === "IntentQueued")).toHaveLength(1);
  });

  it("artex_seed queues its recon intent through the ledger", async () => {
    const ctx = createMockContext({ target: "10.0.0.5", event: { type: "EngagementStarted", payload: {} } });
    await action("artex_seed").run!(ctx);
    expect(ctx.queuedIntents).toHaveLength(1);
    expect(ctx.emitted[0].type).toBe("IntentQueued");
    expect(String(ctx.emitted[0].payload.goal)).toContain("10.0.0.5");
  });
});
