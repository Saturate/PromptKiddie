import { describe, it, expect } from "vitest";
import { createMockContext } from "../sdk.js";
import { ARTEX_PLAYBOOK } from "../actions/artex.js";

function action(name: string) {
  const a = ARTEX_PLAYBOOK.actions.find((x) => x.name === name);
  if (!a) throw new Error(`action ${name} not found`);
  return a;
}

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
  it("is a prompt-only agent action so the daemon spawns it on a stall", () => {
    const p = action("artex_planner");
    expect(p.prompt).toBeTruthy();
    expect(p.run).toBeUndefined();
  });

  it("triggers on StallDetected and tells the agent to use the loop tools", () => {
    const p = action("artex_planner");
    expect(
      p.on({ id: "e", type: "StallDetected", payload: { round: 1 }, source: "daemon", engagementId: "t", createdAt: new Date() }),
    ).toBe(true);
    expect(p.prompt).toContain("queue_intent");
    expect(p.prompt).toContain("judge_goal");
  });

  it("does not trigger on unrelated events", () => {
    const p = action("artex_planner");
    expect(
      p.on({ id: "e", type: "IntentQueued", payload: {}, source: "t", engagementId: "t", createdAt: new Date() }),
    ).toBe(false);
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
