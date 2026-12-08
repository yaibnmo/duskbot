import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { RuntimeEvent } from "../shared/runtime-events.ts";
import {
  DEFAULT_STEP_TIMEOUT_MINUTES,
  evaluateStepCondition,
  MAX_WORKFLOW_BOT_DEPTH,
  MAX_WORKFLOW_OUTPUT_CHARS,
  MAX_WORKFLOW_RUNS,
  nextWorkflowRunAt,
  normalizeWorkflowSteps,
  normalizeWorkflowTrigger,
  orderWorkflowSteps,
  renderWorkflowStepPrompt,
  truncateWorkflowOutput,
  type Workflow,
  type WorkflowInput,
  type WorkflowPatch,
  type WorkflowRun,
  type WorkflowRunTriggerSource,
  type WorkflowStep,
  type WorkflowStepRun,
} from "../shared/workflows.ts";
import { redactSecretsInText } from "./redact.ts";

export class WorkflowError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "WorkflowError";
    this.status = status;
  }
}

export interface WorkflowBotInfo {
  id: string;
  name: string;
  hidden?: boolean;
}

export interface WorkflowManagerOptions {
  dataDir: string;
  now?: () => number;
  tickMs?: number;
  bot: (botId: string) => WorkflowBotInfo | undefined;
  createTask: (botId: string, title: string) => { threadId: string } | null;
  startTurn: (
    botId: string,
    threadId: string,
    prompt: string,
    onDispatchError: (message: string) => void,
  ) => Promise<void>;
  cancelTurn?: (botId: string, threadId: string, reason: string) => Promise<void>;
  hasPendingDelegations?: (threadId: string) => boolean;
  emit?: (event: { kind: "workflow"; workflow: Workflow } | { kind: "workflow.deleted"; workflowId: string } | { kind: "workflow.run"; run: WorkflowRun }) => void;
}

interface PersistedWorkflows {
  version: 1;
  workflows: Workflow[];
  runs: WorkflowRun[];
}

interface ActiveStepExecution {
  runId: string;
  workflowId: string;
  stepIndex: number;
  botId: string;
  threadId: string;
  depth: number;
  chainWorkflowIds: string[];
  timer?: ReturnType<typeof setTimeout>;
  outputBuffer: string;
  lastError?: string;
}

const BOT_TRIGGER_COOLDOWN_MS = 5_000;

function cloneWorkflow(w: Workflow): Workflow {
  return structuredClone(w);
}

function cloneRun(r: WorkflowRun): WorkflowRun {
  return structuredClone(r);
}

export class WorkflowManager {
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly options: WorkflowManagerOptions;
  private workflows: Workflow[] = [];
  private runs: WorkflowRun[] = [];
  private activeByThread = new Map<string, ActiveStepExecution>();
  private activeByRun = new Map<string, ActiveStepExecution>();
  private lastBotTriggerAt = new Map<string, number>();
  private tickTimer?: ReturnType<typeof setInterval>;
  private closing = false;

  constructor(options: WorkflowManagerOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.filePath = join(options.dataDir, "workflows.json");
    this.load();
    const tickMs = options.tickMs ?? 15_000;
    if (tickMs > 0) {
      this.tickTimer = setInterval(() => this.tick(), tickMs);
      this.tickTimer.unref?.();
    }
  }

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedWorkflows>;
      if (Array.isArray(raw.workflows)) {
        this.workflows = raw.workflows.filter((w): w is Workflow => Boolean(w && typeof w.id === "string" && typeof w.name === "string"));
      }
      if (Array.isArray(raw.runs)) {
        const now = this.now();
        this.runs = raw.runs
          .filter((r): r is WorkflowRun => Boolean(r && typeof r.id === "string" && typeof r.workflowId === "string"))
          .slice(0, MAX_WORKFLOW_RUNS)
          .map((r) => {
            if (r.status === "running" || r.status === "queued") {
              return {
                ...r,
                status: "failed" as const,
                error: "Interrompu par un redémarrage de dusk bot.",
                finishedAt: now,
                steps: r.steps.map((s) => (s.status === "running" ? { ...s, status: "failed" as const, error: "Interrompu par un redémarrage.", finishedAt: now } : s)),
              };
            }
            return r;
          });
      }
    } catch (error) {
      console.error("workflows: failed to load workflows.json", error);
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const payload: PersistedWorkflows = {
        version: 1,
        workflows: this.workflows,
        runs: this.runs.slice(0, MAX_WORKFLOW_RUNS),
      };
      const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      renameSync(tmp, this.filePath);
    } catch (error) {
      console.error("workflows: failed to save workflows.json", error);
    }
  }

  close(): void {
    this.closing = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
    for (const active of this.activeByRun.values()) {
      if (active.timer) clearTimeout(active.timer);
    }
    this.activeByRun.clear();
    this.activeByThread.clear();
  }

  listWorkflows(): Workflow[] {
    return this.workflows.map(cloneWorkflow);
  }

  getWorkflow(id: string): Workflow | null {
    const found = this.workflows.find((w) => w.id === id);
    return found ? cloneWorkflow(found) : null;
  }

  listRuns(workflowId?: string, limit = 30): WorkflowRun[] {
    const filtered = workflowId ? this.runs.filter((r) => r.workflowId === workflowId) : this.runs;
    return filtered.slice(0, Math.max(1, Math.min(MAX_WORKFLOW_RUNS, limit))).map(cloneRun);
  }

  getRun(runId: string): WorkflowRun | null {
    const found = this.runs.find((r) => r.id === runId);
    return found ? cloneRun(found) : null;
  }

  /** Returns active workflow context if `threadId` is currently executing a workflow step. */
  activeContextForThread(threadId: string): { runId: string; workflowId: string; depth: number; chainWorkflowIds: string[] } | null {
    const active = this.activeByThread.get(threadId);
    if (!active) return null;
    return {
      runId: active.runId,
      workflowId: active.workflowId,
      depth: active.depth,
      chainWorkflowIds: [...active.chainWorkflowIds],
    };
  }

  private validateStepsBots(steps: readonly WorkflowStep[]): void {
    for (const step of steps) {
      const bot = this.options.bot(step.botId);
      if (!bot || bot.hidden) {
        throw new WorkflowError(`Bot introuvable ou archivé pour l'étape « ${step.name} » (${step.botId}).`, 400);
      }
    }
  }

  createWorkflow(input: WorkflowInput, createdBy?: string): Workflow {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) throw new WorkflowError("Le workflow doit avoir un nom.");
    const now = this.now();
    const enabled = input.enabled !== false;
    let trigger;
    let steps;
    try {
      trigger = normalizeWorkflowTrigger(input.trigger, now);
      steps = normalizeWorkflowSteps(input.steps);
    } catch (error) {
      throw new WorkflowError(error instanceof Error ? error.message : String(error), 400);
    }
    this.validateStepsBots(steps);
    const maxConcurrentRuns = input.maxConcurrentRuns != null && Number.isFinite(Number(input.maxConcurrentRuns))
      ? Math.max(1, Math.min(5, Math.floor(Number(input.maxConcurrentRuns))))
      : 1;
    const workflow: Workflow = {
      id: randomUUID(),
      name: name.slice(0, 120),
      ...(typeof input.description === "string" && input.description.trim() ? { description: input.description.trim().slice(0, 500) } : {}),
      enabled,
      trigger,
      steps,
      maxConcurrentRuns,
      createdAt: now,
      updatedAt: now,
      nextRunAt: nextWorkflowRunAt(trigger, enabled, now),
      ...(createdBy ? { createdBy } : {}),
    };
    this.workflows.unshift(workflow);
    this.save();
    this.options.emit?.({ kind: "workflow", workflow: cloneWorkflow(workflow) });
    return cloneWorkflow(workflow);
  }

  updateWorkflow(id: string, patch: WorkflowPatch): Workflow {
    const existing = this.workflows.find((w) => w.id === id);
    if (!existing) throw new WorkflowError("Workflow introuvable.", 404);
    const now = this.now();
    const name = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!name) throw new WorkflowError("Le nom du workflow ne peut pas être vide.");
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    let trigger = existing.trigger;
    let steps = existing.steps;
    try {
      if (patch.trigger !== undefined) trigger = normalizeWorkflowTrigger(patch.trigger, now);
      if (patch.steps !== undefined) steps = normalizeWorkflowSteps(patch.steps);
    } catch (error) {
      throw new WorkflowError(error instanceof Error ? error.message : String(error), 400);
    }
    if (patch.steps !== undefined) this.validateStepsBots(steps);

    existing.name = name.slice(0, 120);
    if (patch.description !== undefined) {
      const desc = patch.description.trim();
      if (desc) existing.description = desc.slice(0, 500);
      else delete existing.description;
    }
    existing.enabled = enabled;
    existing.trigger = trigger;
    existing.steps = steps;
    if (patch.maxConcurrentRuns !== undefined && Number.isFinite(Number(patch.maxConcurrentRuns))) {
      existing.maxConcurrentRuns = Math.max(1, Math.min(5, Math.floor(Number(patch.maxConcurrentRuns))));
    }
    existing.updatedAt = now;
    existing.nextRunAt = nextWorkflowRunAt(existing.trigger, existing.enabled, now);
    this.save();
    this.options.emit?.({ kind: "workflow", workflow: cloneWorkflow(existing) });
    return cloneWorkflow(existing);
  }

  deleteWorkflow(id: string): boolean {
    const idx = this.workflows.findIndex((w) => w.id === id);
    if (idx === -1) return false;
    // Cancel any active run of this workflow
    for (const run of this.runs) {
      if (run.workflowId === id && (run.status === "running" || run.status === "queued")) {
        void this.cancelRun(run.id);
      }
    }
    this.workflows.splice(idx, 1);
    this.save();
    this.options.emit?.({ kind: "workflow.deleted", workflowId: id });
    return true;
  }

  startRun(
    workflowId: string,
    opts: {
      input?: string;
      triggerSource: WorkflowRunTriggerSource;
      triggeredByBotId?: string;
      callerThreadId?: string;
    },
  ): WorkflowRun {
    const workflow = this.workflows.find((w) => w.id === workflowId);
    if (!workflow) throw new WorkflowError("Workflow introuvable.", 404);
    if (workflow.steps.length === 0) throw new WorkflowError("Ce workflow n'a aucune étape.");

    // Guardrail 1: Anti-loop / recursion depth when called from a bot inside an active workflow
    let depth = 0;
    let chainWorkflowIds = [workflow.id];
    if (opts.callerThreadId) {
      const caller = this.activeByThread.get(opts.callerThreadId);
      if (caller) {
        if (caller.chainWorkflowIds.includes(workflow.id)) {
          throw new WorkflowError("Boucle détectée : un workflow ne peut pas se relancer lui-même.", 409);
        }
        depth = caller.depth + 1;
        if (depth > MAX_WORKFLOW_BOT_DEPTH) {
          throw new WorkflowError(`Profondeur maximale d'enchaînement atteinte (${MAX_WORKFLOW_BOT_DEPTH}).`, 409);
        }
        chainWorkflowIds = [...caller.chainWorkflowIds, workflow.id];
      }
    }

    // Guardrail 2: Concurrency limit
    const maxConcurrent = workflow.maxConcurrentRuns ?? 1;
    const activeCount = this.runs.filter((r) => r.workflowId === workflow.id && (r.status === "running" || r.status === "queued")).length;
    if (activeCount >= maxConcurrent) {
      throw new WorkflowError("Ce workflow est déjà en cours d'exécution.", 409);
    }

    // Guardrail 3: Bot trigger cooldown
    const now = this.now();
    if (opts.triggerSource === "bot") {
      const last = this.lastBotTriggerAt.get(workflow.id) ?? 0;
      if (now - last < BOT_TRIGGER_COOLDOWN_MS) {
        throw new WorkflowError("Attends quelques secondes avant de relancer ce workflow depuis un bot.", 429);
      }
      this.lastBotTriggerAt.set(workflow.id, now);
    }

    const orderedSteps = orderWorkflowSteps(workflow.steps);
    const stepRuns: WorkflowStepRun[] = orderedSteps.map((step) => ({
      stepId: step.id,
      stepName: step.name,
      botId: step.botId,
      botName: this.options.bot(step.botId)?.name,
      status: "pending",
    }));

    const run: WorkflowRun = {
      id: randomUUID(),
      workflowId: workflow.id,
      workflowName: workflow.name,
      triggerSource: opts.triggerSource,
      ...(opts.triggeredByBotId ? { triggeredByBotId: opts.triggeredByBotId } : {}),
      ...(opts.input?.trim() ? { input: opts.input.trim().slice(0, 8_000) } : {}),
      status: "running",
      currentStepIndex: 0,
      steps: stepRuns,
      createdAt: now,
      startedAt: now,
    };

    workflow.lastRunAt = now;
    this.runs.unshift(run);
    if (this.runs.length > MAX_WORKFLOW_RUNS) {
      this.runs.length = MAX_WORKFLOW_RUNS;
    }
    this.save();
    this.options.emit?.({ kind: "workflow", workflow: cloneWorkflow(workflow) });
    this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });

    queueMicrotask(() => {
      void this.executeStep(run.id, orderedSteps, 0, depth, chainWorkflowIds);
    });

    return cloneRun(run);
  }

  async cancelRun(runId: string): Promise<WorkflowRun | null> {
    const run = this.runs.find((r) => r.id === runId);
    if (!run) return null;
    if (run.status !== "running" && run.status !== "queued") return cloneRun(run);
    const now = this.now();
    const active = this.activeByRun.get(runId);
    if (active) {
      if (active.timer) clearTimeout(active.timer);
      this.activeByRun.delete(runId);
      this.activeByThread.delete(active.threadId);
      await this.options.cancelTurn?.(active.botId, active.threadId, "Workflow annulé").catch(() => {});
    }
    run.status = "cancelled";
    run.error = "Annulé par l'utilisateur.";
    run.finishedAt = now;
    for (const step of run.steps) {
      if (step.status === "running" || step.status === "pending") {
        step.status = "cancelled";
        step.finishedAt = now;
      }
    }
    this.save();
    this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });
    return cloneRun(run);
  }

  private async executeStep(
    runId: string,
    orderedSteps: WorkflowStep[],
    stepIndex: number,
    depth: number,
    chainWorkflowIds: string[],
  ): Promise<void> {
    if (this.closing) return;
    const run = this.runs.find((r) => r.id === runId);
    if (!run || run.status !== "running") return;

    if (stepIndex >= orderedSteps.length) {
      this.finishRun(run, "completed");
      return;
    }

    const step = orderedSteps[stepIndex];
    const stepRun = run.steps[stepIndex];
    const prevStepRun = stepIndex > 0 ? run.steps[stepIndex - 1] : undefined;
    run.currentStepIndex = stepIndex;

    // 1. Evaluate condition
    const cond = evaluateStepCondition(step.condition, prevStepRun);
    if (!cond.run) {
      stepRun.status = "skipped";
      stepRun.output = cond.reason;
      stepRun.finishedAt = this.now();
      this.save();
      this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });
      await this.executeStep(runId, orderedSteps, stepIndex + 1, depth, chainWorkflowIds);
      return;
    }

    // 2. Check bot
    const bot = this.options.bot(step.botId);
    if (!bot || bot.hidden) {
      this.handleStepFailure(run, orderedSteps, stepIndex, depth, chainWorkflowIds, `Bot introuvable ou archivé (${step.botId}).`);
      return;
    }
    stepRun.botName = bot.name;

    // 3. Create task thread for this step
    const title = `Workflow : ${run.workflowName} (${stepIndex + 1}/${orderedSteps.length} · ${step.name})`.slice(0, 120);
    const task = this.options.createTask(step.botId, title);
    if (!task) {
      this.handleStepFailure(run, orderedSteps, stepIndex, depth, chainWorkflowIds, "Impossible de créer la conversation pour cette étape.");
      return;
    }

    // 4. Render prompt with previous outputs
    const stepOutputs: Record<string, string> = {};
    let lastCompletedOutput = "";
    for (let i = 0; i < stepIndex; i++) {
      const prev = run.steps[i];
      if (prev.status === "completed" && prev.output) {
        stepOutputs[prev.stepId] = prev.output;
        lastCompletedOutput = prev.output;
      }
    }
    const prompt = renderWorkflowStepPrompt({
      workflowName: run.workflowName,
      step,
      stepIndex,
      totalSteps: orderedSteps.length,
      input: run.input,
      prevOutput: lastCompletedOutput,
      stepOutputs,
    });

    const now = this.now();
    stepRun.status = "running";
    stepRun.threadId = task.threadId;
    stepRun.startedAt = now;

    const timeoutMs = (step.timeoutMinutes ?? DEFAULT_STEP_TIMEOUT_MINUTES) * 60_000;
    const active: ActiveStepExecution = {
      runId: run.id,
      workflowId: run.workflowId,
      stepIndex,
      botId: step.botId,
      threadId: task.threadId,
      depth,
      chainWorkflowIds,
      outputBuffer: "",
    };
    active.timer = setTimeout(() => {
      if (this.activeByThread.get(task.threadId) !== active) return;
      this.activeByThread.delete(task.threadId);
      this.activeByRun.delete(run.id);
      void this.options.cancelTurn?.(step.botId, task.threadId, "Timeout d'étape de workflow").catch(() => {});
      this.handleStepFailure(run, orderedSteps, stepIndex, depth, chainWorkflowIds, `Délai dépassé (${step.timeoutMinutes ?? DEFAULT_STEP_TIMEOUT_MINUTES} min).`);
    }, timeoutMs);
    active.timer.unref?.();

    this.activeByThread.set(task.threadId, active);
    this.activeByRun.set(run.id, active);
    this.save();
    this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });

    // Store orderedSteps on active execution for continuation
    this.stepPlans.set(run.id, orderedSteps);

    try {
      await this.options.startTurn(step.botId, task.threadId, prompt, (message) => {
        if (this.activeByThread.get(task.threadId) !== active) return;
        this.clearActive(active);
        this.handleStepFailure(run, orderedSteps, stepIndex, depth, chainWorkflowIds, message);
      });
    } catch (error) {
      if (this.activeByThread.get(task.threadId) !== active) return;
      this.clearActive(active);
      this.handleStepFailure(run, orderedSteps, stepIndex, depth, chainWorkflowIds, error instanceof Error ? error.message : String(error));
    }
  }

  private stepPlans = new Map<string, WorkflowStep[]>();

  private clearActive(active: ActiveStepExecution): void {
    if (active.timer) clearTimeout(active.timer);
    this.activeByThread.delete(active.threadId);
    this.activeByRun.delete(active.runId);
  }

  handleRuntimeEvent(event: RuntimeEvent): WorkflowRun | null {
    const active = this.activeByThread.get(event.threadId);
    if (!active) return null;
    const run = this.runs.find((r) => r.id === active.runId);
    if (!run || run.status !== "running") {
      this.clearActive(active);
      return null;
    }

    if (event.type === "item.completed" && event.itemType === "assistant_text") {
      const cleaned = redactSecretsInText(event.text).trim();
      if (cleaned) {
        active.outputBuffer = truncateWorkflowOutput(cleaned, MAX_WORKFLOW_OUTPUT_CHARS);
        run.steps[active.stepIndex].output = active.outputBuffer;
        this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });
      }
      return cloneRun(run);
    }

    if (event.type === "runtime.error") {
      active.lastError = redactSecretsInText(event.message).slice(0, 500);
      return cloneRun(run);
    }

    if (event.type === "turn.completed") {
      if (this.closing) return null;
      if (event.ok && this.options.hasPendingDelegations?.(event.threadId) === true) {
        // Wait for delegated sub-work to resume and finish this thread.
        return cloneRun(run);
      }
      this.clearActive(active);
      const orderedSteps = this.stepPlans.get(run.id) ?? [];
      if (!event.ok) {
        const reason = active.lastError || (event.stopReason ? `Arrêté (${event.stopReason})` : "L'étape a échoué.");
        this.handleStepFailure(run, orderedSteps, active.stepIndex, active.depth, active.chainWorkflowIds, reason);
        return cloneRun(run);
      }

      const stepRun = run.steps[active.stepIndex];
      stepRun.status = "completed";
      stepRun.output = active.outputBuffer || "(Aucune réponse texte)";
      stepRun.finishedAt = this.now();
      this.save();
      this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });

      queueMicrotask(() => {
        void this.executeStep(run.id, orderedSteps, active.stepIndex + 1, active.depth, active.chainWorkflowIds);
      });
      return cloneRun(run);
    }

    return null;
  }

  private handleStepFailure(
    run: WorkflowRun,
    orderedSteps: WorkflowStep[],
    stepIndex: number,
    depth: number,
    chainWorkflowIds: string[],
    error: string,
  ): void {
    const step = orderedSteps[stepIndex];
    const stepRun = run.steps[stepIndex];
    const now = this.now();
    stepRun.status = "failed";
    stepRun.error = error.slice(0, 500);
    stepRun.finishedAt = now;

    if (step?.onError === "continue") {
      this.save();
      this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });
      queueMicrotask(() => {
        void this.executeStep(run.id, orderedSteps, stepIndex + 1, depth, chainWorkflowIds);
      });
      return;
    }

    for (let i = stepIndex + 1; i < run.steps.length; i++) {
      if (run.steps[i].status === "pending") {
        run.steps[i].status = "cancelled";
        run.steps[i].finishedAt = now;
      }
    }
    this.finishRun(run, "failed", error);
  }

  private finishRun(run: WorkflowRun, status: "completed" | "failed", error?: string): void {
    this.stepPlans.delete(run.id);
    run.status = status;
    run.finishedAt = this.now();
    if (error) run.error = error.slice(0, 500);
    const lastCompleted = [...run.steps].reverse().find((s) => s.status === "completed" && s.output);
    if (lastCompleted?.output) run.finalOutput = lastCompleted.output;
    this.save();
    this.options.emit?.({ kind: "workflow.run", run: cloneRun(run) });
  }

  /** Scheduler tick: starts any enabled scheduled workflow whose `nextRunAt <= now`. */
  tick(): void {
    if (this.closing) return;
    const now = this.now();
    let changed = false;
    for (const workflow of this.workflows) {
      if (!workflow.enabled || workflow.trigger.type !== "schedule") continue;
      if (workflow.nextRunAt == null) {
        workflow.nextRunAt = nextWorkflowRunAt(workflow.trigger, true, now);
        changed = true;
        continue;
      }
      if (workflow.nextRunAt <= now) {
        const dueAt = workflow.nextRunAt;
        workflow.nextRunAt = nextWorkflowRunAt(workflow.trigger, true, Math.max(now, dueAt));
        changed = true;
        try {
          this.startRun(workflow.id, { triggerSource: "schedule" });
        } catch (error) {
          console.warn(`workflows: skipped scheduled run for ${workflow.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    if (changed) this.save();
  }
}
