import { nextCronRuns, normalizeCronSchedule, type RoutineCronSchedule } from "./routine-schedule.ts";

export const MAX_WORKFLOW_STEPS = 20;
export const MAX_WORKFLOW_RUNS = 60;
export const MAX_WORKFLOW_OUTPUT_CHARS = 12_000;
export const MAX_WORKFLOW_BOT_DEPTH = 2;
export const DEFAULT_STEP_TIMEOUT_MINUTES = 10;
export const MAX_STEP_TIMEOUT_MINUTES = 60;

export type WorkflowSchedule =
  | { type: "daily"; time: string; weekdays: number[]; timeZone?: string }
  | { type: "interval"; everyMinutes: number; anchorAt: number }
  | RoutineCronSchedule;

export type WorkflowTrigger =
  | { type: "manual" }
  | { type: "schedule"; schedule: WorkflowSchedule };

export type WorkflowStepConditionMode =
  | "always"
  | "if_prev_ok"
  | "if_contains"
  | "if_not_contains";

export interface WorkflowStepCondition {
  mode: WorkflowStepConditionMode;
  value?: string;
}

export type WorkflowStepErrorPolicy = "stop" | "continue";

export interface WorkflowStepPosition {
  x: number;
  y: number;
}

export interface WorkflowStep {
  id: string;
  name: string;
  botId: string;
  prompt: string;
  condition?: WorkflowStepCondition;
  onError?: WorkflowStepErrorPolicy;
  timeoutMinutes?: number;
  /** Optional upstream step IDs (prepares DAG / visual graph execution in Phase 3). */
  dependsOn?: string[];
  /** Optional canvas coordinates for Phase 3 visual graph editor. */
  position?: WorkflowStepPosition;
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
  maxConcurrentRuns?: number;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number;
  nextRunAt: number | null;
  createdBy?: string;
}

export interface WorkflowInput {
  name: string;
  description?: string;
  enabled?: boolean;
  trigger?: WorkflowTrigger;
  steps: WorkflowStep[];
  maxConcurrentRuns?: number;
}

export interface WorkflowPatch {
  name?: string;
  description?: string;
  enabled?: boolean;
  trigger?: WorkflowTrigger;
  steps?: WorkflowStep[];
  maxConcurrentRuns?: number;
}

export type WorkflowRunTriggerSource = "manual" | "schedule" | "bot";
export type WorkflowRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type WorkflowStepRunStatus = "pending" | "running" | "completed" | "skipped" | "failed" | "cancelled";

export interface WorkflowStepRun {
  stepId: string;
  stepName: string;
  botId: string;
  botName?: string;
  threadId?: string;
  status: WorkflowStepRunStatus;
  output?: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  triggerSource: WorkflowRunTriggerSource;
  triggeredByBotId?: string;
  input?: string;
  status: WorkflowRunStatus;
  currentStepIndex?: number;
  steps: WorkflowStepRun[];
  finalOutput?: string;
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function slugifyStepId(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || `step-${fallbackIndex + 1}`;
}

export function normalizeWorkflowSchedule(raw: unknown, now = Date.now()): WorkflowSchedule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Planification invalide.");
  }
  const input = raw as Record<string, unknown>;
  if (input.type === "cron") {
    return normalizeCronSchedule({ type: "cron", expression: input.expression, timeZone: input.timeZone }, now);
  }
  if (input.type === "interval") {
    const everyMinutes = Number(input.everyMinutes);
    if (!Number.isFinite(everyMinutes) || everyMinutes < 5 || everyMinutes > 43_200) {
      throw new Error("L'intervalle doit être compris entre 5 minutes et 30 jours.");
    }
    const anchorAt = Number.isFinite(Number(input.anchorAt)) ? Math.floor(Number(input.anchorAt)) : now;
    return { type: "interval", everyMinutes: Math.floor(everyMinutes), anchorAt };
  }
  if (input.type === "daily") {
    const time = typeof input.time === "string" ? input.time.trim() : "";
    if (!TIME_RE.test(time)) {
      throw new Error("L'heure doit être au format HH:MM (ex: 09:00).");
    }
    const rawDays = Array.isArray(input.weekdays) ? input.weekdays : [0, 1, 2, 3, 4, 5, 6];
    const weekdays = [...new Set(rawDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
    if (weekdays.length === 0) {
      throw new Error("Choisis au moins un jour de la semaine.");
    }
    const timeZone = typeof input.timeZone === "string" && input.timeZone.trim() ? input.timeZone.trim() : undefined;
    if (timeZone) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
      } catch {
        throw new Error("Fuseau horaire IANA invalide.");
      }
    }
    return { type: "daily", time, weekdays, ...(timeZone ? { timeZone } : {}) };
  }
  throw new Error("Type de planification non pris en charge (daily, interval ou cron).");
}

export function normalizeWorkflowTrigger(raw: unknown, now = Date.now()): WorkflowTrigger {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "manual" };
  }
  const input = raw as Record<string, unknown>;
  if (input.type === "manual") return { type: "manual" };
  if (input.type === "schedule") {
    return { type: "schedule", schedule: normalizeWorkflowSchedule(input.schedule, now) };
  }
  throw new Error("Déclencheur invalide (manual ou schedule).");
}

/** Computes the next run epoch ms strictly after `after`. */
export function nextWorkflowRunAt(trigger: WorkflowTrigger, enabled: boolean, after = Date.now()): number | null {
  if (!enabled || trigger.type !== "schedule") return null;
  const { schedule } = trigger;
  if (schedule.type === "cron") {
    return nextCronRuns(schedule, after, 1)[0] ?? null;
  }
  if (schedule.type === "interval") {
    const stepMs = schedule.everyMinutes * 60_000;
    if (after < schedule.anchorAt) return schedule.anchorAt;
    const elapsed = after - schedule.anchorAt;
    const periods = Math.floor(elapsed / stepMs) + 1;
    return schedule.anchorAt + periods * stepMs;
  }
  if (schedule.type === "daily") {
    const match = TIME_RE.exec(schedule.time);
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const tz = schedule.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    // Convert daily+weekdays into a 5-field cron expression in that IANA timezone
    const cronDays = schedule.weekdays.length === 7 ? "*" : schedule.weekdays.join(",");
    const expr = `${minute} ${hour} * * ${cronDays}`;
    try {
      return nextCronRuns({ type: "cron", expression: expr, timeZone: tz }, after, 1)[0] ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeWorkflowSteps(rawSteps: unknown): WorkflowStep[] {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error("Un workflow doit contenir au moins une étape.");
  }
  if (rawSteps.length > MAX_WORKFLOW_STEPS) {
    throw new Error(`Maximum ${MAX_WORKFLOW_STEPS} étapes par workflow.`);
  }
  const seenIds = new Set<string>();
  const steps: WorkflowStep[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Étape #${i + 1} invalide.`);
    }
    const obj = raw as Record<string, unknown>;
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 120) : `Étape ${i + 1}`;
    const baseId = typeof obj.id === "string" && obj.id.trim() ? slugifyStepId(obj.id, i) : slugifyStepId(name, i);
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId.slice(0, 27)}-${suffix++}`;
    }
    seenIds.add(id);

    const botId = typeof obj.botId === "string" ? obj.botId.trim() : "";
    if (!botId) {
      throw new Error(`L'étape « ${name} » doit choisir un bot.`);
    }
    const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
    if (!prompt) {
      throw new Error(`L'étape « ${name} » doit avoir des instructions.`);
    }

    let condition: WorkflowStepCondition | undefined;
    if (obj.condition && typeof obj.condition === "object" && !Array.isArray(obj.condition)) {
      const c = obj.condition as Record<string, unknown>;
      const mode = c.mode;
      if (mode === "always" || mode === "if_prev_ok" || mode === "if_contains" || mode === "if_not_contains") {
        const value = typeof c.value === "string" ? c.value.trim() : undefined;
        condition = value ? { mode, value } : { mode };
      }
    }

    const onError: WorkflowStepErrorPolicy = obj.onError === "continue" ? "continue" : "stop";
    const rawTimeout = obj.timeoutMinutes != null ? Number(obj.timeoutMinutes) : undefined;
    const timeoutMinutes = rawTimeout != null && Number.isFinite(rawTimeout)
      ? Math.max(1, Math.min(MAX_STEP_TIMEOUT_MINUTES, Math.floor(rawTimeout)))
      : undefined;

    const dependsOn = Array.isArray(obj.dependsOn)
      ? [...new Set(obj.dependsOn.filter((d): d is string => typeof d === "string" && d.trim().length > 0).map((d) => d.trim()))]
      : undefined;

    let position: WorkflowStepPosition | undefined;
    if (obj.position && typeof obj.position === "object" && !Array.isArray(obj.position)) {
      const p = obj.position as Record<string, unknown>;
      if (Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) {
        position = { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) };
      }
    }

    steps.push({
      id,
      name,
      botId,
      prompt: prompt.slice(0, 20_000),
      ...(condition && condition.mode !== "always" ? { condition } : {}),
      ...(onError !== "stop" ? { onError } : {}),
      ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
      ...(position ? { position } : {}),
    });
  }

  // Validate dependsOn references and detect cycles
  const validIds = new Set(steps.map((s) => s.id));
  for (const step of steps) {
    if (!step.dependsOn) continue;
    for (const dep of step.dependsOn) {
      if (!validIds.has(dep)) {
        throw new Error(`L'étape « ${step.name} » dépend d'une étape inconnue (${dep}).`);
      }
      if (dep === step.id) {
        throw new Error(`L'étape « ${step.name} » ne peut pas dépendre d'elle-même.`);
      }
    }
  }
  orderWorkflowSteps(steps);
  return steps;
}

/** Orders steps respecting `dependsOn` if present, preserving declared order for ties, and throwing on cycles. */
export function orderWorkflowSteps(steps: readonly WorkflowStep[]): WorkflowStep[] {
  const hasDeps = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
  if (!hasDeps) return [...steps];

  const byId = new Map(steps.map((s, idx) => [s.id, { step: s, idx }]));
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const s of steps) {
    inDegree.set(s.id, 0);
    children.set(s.id, []);
  }
  for (const s of steps) {
    for (const dep of s.dependsOn ?? []) {
      if (!byId.has(dep)) continue;
      inDegree.set(s.id, (inDegree.get(s.id) ?? 0) + 1);
      children.get(dep)!.push(s.id);
    }
  }
  const ready = steps.filter((s) => (inDegree.get(s.id) ?? 0) === 0).map((s) => s.id);
  const result: WorkflowStep[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => byId.get(a)!.idx - byId.get(b)!.idx);
    const id = ready.shift()!;
    result.push(byId.get(id)!.step);
    for (const child of children.get(id) ?? []) {
      const next = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, next);
      if (next === 0) ready.push(child);
    }
  }
  if (result.length !== steps.length) {
    throw new Error("Cycle détecté dans les dépendances des étapes du workflow.");
  }
  return result;
}

export function truncateWorkflowOutput(text: string, maxChars = MAX_WORKFLOW_OUTPUT_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

export function renderWorkflowStepPrompt(opts: {
  workflowName: string;
  step: WorkflowStep;
  stepIndex: number;
  totalSteps: number;
  input?: string;
  prevOutput?: string;
  stepOutputs: Record<string, string>;
}): string {
  const { workflowName, step, stepIndex, totalSteps, input = "", prevOutput = "", stepOutputs } = opts;
  const rendered = step.prompt.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    if (key === "input") return input;
    if (key === "prev") return prevOutput;
    if (key === "workflow.name") return workflowName;
    if (key.startsWith("steps.")) {
      const stepId = key.slice("steps.".length);
      return stepOutputs[stepId] ?? "";
    }
    return "";
  });

  const header = `[Workflow "${workflowName.replace(/[[\]\s]+/g, " ").trim()}" · Étape ${stepIndex + 1}/${totalSteps} : ${step.name.replace(/[[\]\s]+/g, " ").trim()}]`;
  const hasExplicitPrev = /\{\{\s*(prev|steps\.[a-zA-Z0-9_-]+)\s*\}\}/.test(step.prompt);
  const carryBlock = !hasExplicitPrev && prevOutput.trim()
    ? `\n\n<previous-step-output>\n${truncateWorkflowOutput(prevOutput, 6_000)}\n</previous-step-output>`
    : "";
  const hasExplicitInput = /\{\{\s*input\s*\}\}/.test(step.prompt);
  const inputBlock = !hasExplicitInput && stepIndex === 0 && input.trim()
    ? `\n\n<workflow-input>\n${truncateWorkflowOutput(input, 4_000)}\n</workflow-input>`
    : "";

  return `${header}\n${rendered}${inputBlock}${carryBlock}`;
}

export function evaluateStepCondition(
  condition: WorkflowStepCondition | undefined,
  prevStep: { status: WorkflowStepRunStatus; output?: string } | undefined,
): { run: boolean; reason?: string } {
  if (!condition || condition.mode === "always") return { run: true };
  if (!prevStep) return { run: true };
  if (condition.mode === "if_prev_ok") {
    if (prevStep.status === "completed") return { run: true };
    return { run: false, reason: `Ignorée : l'étape précédente n'a pas réussi (${prevStep.status}).` };
  }
  const needle = (condition.value ?? "").trim().toLowerCase();
  const haystack = (prevStep.output ?? "").toLowerCase();
  if (condition.mode === "if_contains") {
    if (!needle || haystack.includes(needle)) return { run: true };
    return { run: false, reason: `Ignorée : le résultat précédent ne contient pas « ${condition.value} ».` };
  }
  if (condition.mode === "if_not_contains") {
    if (!needle || !haystack.includes(needle)) return { run: true };
    return { run: false, reason: `Ignorée : le résultat précédent contient « ${condition.value} ».` };
  }
  return { run: true };
}
