import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  autoLayoutWorkflowSteps,
  evaluateStepCondition,
  nextWorkflowRunAt,
  orderWorkflowSteps,
  renderWorkflowStepPrompt,
  wouldCreateCycle,
  type WorkflowStep,
} from "../shared/workflows.ts";
import { WorkflowError, WorkflowManager } from "./workflows.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dusk-workflows-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("shared/workflows helpers", () => {
  it("renders template variables and falls back to carrying previous output", () => {
    const step: WorkflowStep = {
      id: "resume",
      name: "Résumé",
      botId: "bot-b",
      prompt: "Résume {{steps.collecte}} pour {{input}}",
    };
    const rendered = renderWorkflowStepPrompt({
      workflowName: "Veille",
      step,
      stepIndex: 1,
      totalSteps: 2,
      input: "IA",
      prevOutput: "Article 1",
      stepOutputs: { collecte: "Article 1" },
    });
    expect(rendered).toContain("Résume Article 1 pour IA");
    expect(rendered).not.toContain("<previous-step-output>");
  });

  it("orders steps respecting dependsOn and rejects cycles", () => {
    const steps: WorkflowStep[] = [
      { id: "c", name: "C", botId: "b1", prompt: "p", dependsOn: ["b"] },
      { id: "a", name: "A", botId: "b1", prompt: "p" },
      { id: "b", name: "B", botId: "b1", prompt: "p", dependsOn: ["a"] },
    ];
    expect(orderWorkflowSteps(steps).map((s) => s.id)).toEqual(["a", "b", "c"]);

    const cyclic: WorkflowStep[] = [
      { id: "a", name: "A", botId: "b1", prompt: "p", dependsOn: ["b"] },
      { id: "b", name: "B", botId: "b1", prompt: "p", dependsOn: ["a"] },
    ];
    expect(() => orderWorkflowSteps(cyclic)).toThrow(/Cycle/);
  });

  it("evaluates step conditions accurately", () => {
    expect(evaluateStepCondition({ mode: "if_contains", value: "ALERTE" }, { status: "completed", output: "Une alerte détectée" }).run).toBe(true);
    expect(evaluateStepCondition({ mode: "if_contains", value: "ALERTE" }, { status: "completed", output: "Rien à signaler" }).run).toBe(false);
    expect(evaluateStepCondition({ mode: "if_not_contains", value: "RIEN" }, { status: "completed", output: "Rien à signaler" }).run).toBe(false);
    expect(evaluateStepCondition({ mode: "if_prev_ok" }, { status: "failed", output: "" }).run).toBe(false);
  });

  it("computes next run times for interval, daily and cron schedules", () => {
    const base = Date.UTC(2026, 11, 8, 8, 0, 0);
    expect(nextWorkflowRunAt({ type: "manual" }, true, base)).toBeNull();
    expect(nextWorkflowRunAt({ type: "schedule", schedule: { type: "interval", everyMinutes: 30, anchorAt: base } }, true, base)).toBe(base + 30 * 60_000);
    const nextCron = nextWorkflowRunAt({ type: "schedule", schedule: { type: "cron", expression: "0 9 * * *", timeZone: "UTC" } }, true, base);
    expect(nextCron).toBe(Date.UTC(2026, 11, 8, 9, 0, 0));
  });
});

describe("WorkflowManager", () => {
  it("persists workflows, chains steps across bots, passes outputs, and handles conditions", async () => {
    const dataDir = makeTempDir();
    let seq = 0;
    const prompts: Array<{ botId: string; threadId: string; prompt: string }> = [];
    const bots = new Map([
      ["bot-1", { id: "bot-1", name: "Chercheur" }],
      ["bot-2", { id: "bot-2", name: "Rédacteur" }],
    ]);

    const manager = new WorkflowManager({
      dataDir,
      tickMs: 0,
      bot: (id) => bots.get(id),
      createTask: () => ({ threadId: `thread-${++seq}` }),
      startTurn: async (botId, threadId, prompt) => {
        prompts.push({ botId, threadId, prompt });
      },
    });

    const wf = manager.createWorkflow({
      name: "Pipeline Veille",
      steps: [
        { id: "collecte", name: "Collecte", botId: "bot-1", prompt: "Cherche sur {{input}}" },
        { id: "filtre", name: "Filtre", botId: "bot-2", prompt: "Ne doit pas tourner", condition: { mode: "if_contains", value: "IMPOSSIBLE" } },
        { id: "synthese", name: "Synthèse", botId: "bot-2", prompt: "Résume : {{steps.collecte}}" },
      ],
    });

    const run = manager.startRun(wf.id, { input: "Rust 2026", triggerSource: "manual" });
    await new Promise((r) => setTimeout(r, 10));

    expect(prompts).toHaveLength(1);
    expect(prompts[0].botId).toBe("bot-1");
    expect(prompts[0].prompt).toContain("Cherche sur Rust 2026");

    // Finish step 1
    manager.handleRuntimeEvent({ type: "item.completed", threadId: "thread-1", turnId: "t1", itemId: "i1", itemType: "assistant_text", text: "Nouveautés Rust" } as never);
    manager.handleRuntimeEvent({ type: "turn.completed", threadId: "thread-1", turnId: "t1", ok: true } as never);
    await new Promise((r) => setTimeout(r, 15));

    // Step 2 should be skipped and step 3 should start automatically
    expect(prompts).toHaveLength(2);
    expect(prompts[1].botId).toBe("bot-2");
    expect(prompts[1].prompt).toContain("Résume : Nouveautés Rust");

    // Finish step 3
    manager.handleRuntimeEvent({ type: "item.completed", threadId: "thread-2", turnId: "t2", itemId: "i2", itemType: "assistant_text", text: "Synthèse finale OK" } as never);
    manager.handleRuntimeEvent({ type: "turn.completed", threadId: "thread-2", turnId: "t2", ok: true } as never);
    await new Promise((r) => setTimeout(r, 15));

    const finalRun = manager.getRun(run.id)!;
    expect(finalRun.status).toBe("completed");
    expect(finalRun.steps.map((s) => s.status)).toEqual(["completed", "skipped", "completed"]);
    expect(finalRun.finalOutput).toBe("Synthèse finale OK");
    manager.close();

    // Reload from disk and verify persistence
    const reloaded = new WorkflowManager({
      dataDir,
      tickMs: 0,
      bot: (id) => bots.get(id),
      createTask: () => null,
      startTurn: async () => {},
    });
    expect(reloaded.listWorkflows()).toHaveLength(1);
    expect(reloaded.listRuns()).toHaveLength(1);
    reloaded.close();
  });

  it("enforces self-loop, concurrency, and error-policy guardrails", async () => {
    const dataDir = makeTempDir();
    let seq = 0;
    const bots = new Map([["bot-1", { id: "bot-1", name: "Bot 1" }]]);
    const manager = new WorkflowManager({
      dataDir,
      tickMs: 0,
      bot: (id) => bots.get(id),
      createTask: () => ({ threadId: `thread-${++seq}` }),
      startTurn: async () => {},
    });

    const wf = manager.createWorkflow({
      name: "Guardrail Test",
      maxConcurrentRuns: 1,
      steps: [
        { id: "s1", name: "S1", botId: "bot-1", prompt: "Do work", onError: "stop" },
        { id: "s2", name: "S2", botId: "bot-1", prompt: "After" },
      ],
    });

    const run = manager.startRun(wf.id, { triggerSource: "manual" });
    await new Promise((r) => setTimeout(r, 10));

    // Self-loop from active thread must be rejected
    expect(() =>
      manager.startRun(wf.id, { triggerSource: "bot", triggeredByBotId: "bot-1", callerThreadId: "thread-1" }),
    ).toThrow(WorkflowError);

    // Concurrent run must be rejected
    expect(() =>
      manager.startRun(wf.id, { triggerSource: "manual" }),
    ).toThrow(/déjà en cours/);

    // Fail step 1 -> step 2 cancelled and run failed
    manager.handleRuntimeEvent({ type: "runtime.error", threadId: "thread-1", message: "boom" } as never);
    manager.handleRuntimeEvent({ type: "turn.completed", threadId: "thread-1", turnId: "t1", ok: false } as never);

    const failed = manager.getRun(run.id)!;
    expect(failed.status).toBe("failed");
    expect(failed.steps[0].status).toBe("failed");
    expect(failed.steps[1].status).toBe("cancelled");
    manager.close();
  });

  it("supports visual DAG blocks: condition branching (Oui/Non), transform, shell, delay cancellation, and cycle/layout helpers", async () => {
    const dataDir = makeTempDir();
    const bots = new Map([["bot-1", { id: "bot-1", name: "Bot 1" }]]);
    const manager = new WorkflowManager({
      dataDir,
      tickMs: 0,
      bot: (id) => bots.get(id),
      createTask: () => ({ threadId: "t-unused" }),
      startTurn: async () => {},
    });

    // Helper checks: cycle detection & auto-layout
    const graphSteps: WorkflowStep[] = [
      { id: "shell-1", name: "Check", kind: "shell", command: "echo 'ALERTE_PRIX'" },
      { id: "cond-1", name: "Est-ce une alerte ?", kind: "condition", condition: { mode: "if_contains", value: "ALERTE" }, dependsOn: ["shell-1"] },
      { id: "oui-branch", name: "Branche Oui", kind: "transform", prompt: "URGENT: {{prev}}", dependsOn: ["cond-1"], dependsOnBranches: { "cond-1": "true" } },
      { id: "non-branch", name: "Branche Non", kind: "transform", prompt: "CALME: {{prev}}", dependsOn: ["cond-1"], dependsOnBranches: { "cond-1": "false" } },
    ];
    expect(wouldCreateCycle(graphSteps, "oui-branch", "shell-1")).toBe(true);
    expect(wouldCreateCycle(graphSteps, "oui-branch", "non-branch")).toBe(false);
    const layout = autoLayoutWorkflowSteps(graphSteps);
    expect(layout.positions["shell-1"].x).toBeLessThan(layout.positions["cond-1"].x);
    expect(layout.positions["cond-1"].x).toBeLessThan(layout.positions["oui-branch"].x);

    const wf = manager.createWorkflow({
      name: "Graphe Conditionnel",
      triggerPosition: { x: 48, y: 200 },
      steps: graphSteps,
    });
    expect(wf.triggerPosition).toEqual({ x: 48, y: 200 });

    const run = manager.startRun(wf.id, { triggerSource: "manual" });
    await new Promise((r) => setTimeout(r, 150));

    const done = manager.getRun(run.id)!;
    expect(done.status).toBe("completed");
    expect(done.steps.map((s) => [s.stepId, s.status, s.branchResult])).toEqual([
      ["shell-1", "completed", undefined],
      ["cond-1", "completed", true],
      ["oui-branch", "completed", undefined],
      ["non-branch", "skipped", undefined],
    ]);
    expect(done.finalOutput).toContain("URGENT: ALERTE_PRIX");

    // Test cancellable delay block
    const delayWf = manager.createWorkflow({
      name: "Pause test",
      steps: [{ id: "pause-1", name: "Attente", kind: "delay", delaySeconds: 60 }],
    });
    const delayRun = manager.startRun(delayWf.id, { triggerSource: "manual" });
    await new Promise((r) => setTimeout(r, 20));
    const cancelled = await manager.cancelRun(delayRun.id);
    expect(cancelled?.status).toBe("cancelled");
    manager.close();
  });
});
