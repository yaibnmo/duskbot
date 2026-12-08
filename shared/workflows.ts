import { nextCronRuns, normalizeCronSchedule, type RoutineCronSchedule } from "./routine-schedule.ts";

export const MAX_WORKFLOW_STEPS = 20;
export const MAX_WORKFLOW_RUNS = 60;
export const MAX_WORKFLOW_OUTPUT_CHARS = 12_000;
export const MAX_WORKFLOW_BOT_DEPTH = 2;
export const DEFAULT_STEP_TIMEOUT_MINUTES = 10;
export const MAX_STEP_TIMEOUT_MINUTES = 60;
export const MAX_DELAY_SECONDS = 3_600;

export type WorkflowSchedule =
  | { type: "daily"; time: string; weekdays: number[]; timeZone?: string }
  | { type: "interval"; everyMinutes: number; anchorAt: number }
  | RoutineCronSchedule;

export type WorkflowTrigger =
  | { type: "manual" }
  | { type: "schedule"; schedule: WorkflowSchedule };

export type WorkflowStepKind =
  | "agent"
  | "condition"
  | "transform"
  | "delay"
  | "http"
  | "shell";

export type WorkflowConditionBranch = "true" | "false";

export type WorkflowHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type WorkflowStepConditionMode =
  | "always"
  | "if_prev_ok"
  | "if_contains"
  | "if_not_contains"
  | "equals"
  | "regex";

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
  /** Block type. Defaults to "agent" when omitted for backwards compatibility. */
  kind?: WorkflowStepKind;
  /** Bot ID (required when kind is "agent"). */
  botId?: string;
  /** Instructions (for "agent") or output template (for "transform"). */
  prompt?: string;
  condition?: WorkflowStepCondition;
  onError?: WorkflowStepErrorPolicy;
  timeoutMinutes?: number;
  /** Delay duration in seconds (for kind === "delay"). */
  delaySeconds?: number;
  /** HTTP request settings (for kind === "http"). */
  httpMethod?: WorkflowHttpMethod;
  httpUrl?: string;
  httpHeaders?: Record<string, string>;
  httpBody?: string;
  /** Local shell command settings (for kind === "shell"). */
  command?: string;
  cwd?: string;
  /** Upstream step IDs forming the visual DAG. */
  dependsOn?: string[];
  /** Optional branch port ("true" | "false") when connecting from a "condition" block. */
  dependsOnBranches?: Record<string, WorkflowConditionBranch>;
  /** Canvas coordinates for the visual graph editor. */
  position?: WorkflowStepPosition;
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  triggerPosition?: WorkflowStepPosition;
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
  triggerPosition?: WorkflowStepPosition;
  steps: WorkflowStep[];
  maxConcurrentRuns?: number;
}

export interface WorkflowPatch {
  name?: string;
  description?: string;
  enabled?: boolean;
  trigger?: WorkflowTrigger;
  triggerPosition?: WorkflowStepPosition;
  steps?: WorkflowStep[];
  maxConcurrentRuns?: number;
}

export type WorkflowRunTriggerSource = "manual" | "schedule" | "bot";
export type WorkflowRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type WorkflowStepRunStatus = "pending" | "running" | "completed" | "skipped" | "failed" | "cancelled";

export interface WorkflowStepRun {
  stepId: string;
  stepName: string;
  kind?: WorkflowStepKind;
  botId?: string;
  botName?: string;
  threadId?: string;
  status: WorkflowStepRunStatus;
  /** For kind === "condition", whether the condition evaluated to true or false. */
  branchResult?: boolean;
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
const VALID_KINDS = new Set<WorkflowStepKind>(["agent", "condition", "transform", "delay", "http", "shell"]);
const VALID_HTTP_METHODS = new Set<WorkflowHttpMethod>(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const VALID_CONDITION_MODES = new Set<WorkflowStepConditionMode>([
  "always",
  "if_prev_ok",
  "if_contains",
  "if_not_contains",
  "equals",
  "regex",
]);

export function getStepKind(step: Pick<WorkflowStep, "kind">): WorkflowStepKind {
  return step.kind && VALID_KINDS.has(step.kind) ? step.kind : "agent";
}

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

export function normalizePosition(raw: unknown): WorkflowStepPosition | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  if (Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) {
    return { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) };
  }
  return undefined;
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
    throw new Error("Un workflow doit contenir au moins un bloc.");
  }
  if (rawSteps.length > MAX_WORKFLOW_STEPS) {
    throw new Error(`Maximum ${MAX_WORKFLOW_STEPS} blocs par workflow.`);
  }
  const seenIds = new Set<string>();
  const steps: WorkflowStep[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Bloc #${i + 1} invalide.`);
    }
    const obj = raw as Record<string, unknown>;
    const rawKind = typeof obj.kind === "string" ? obj.kind.trim().toLowerCase() : "agent";
    const kind: WorkflowStepKind = VALID_KINDS.has(rawKind as WorkflowStepKind) ? (rawKind as WorkflowStepKind) : "agent";

    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 120) : `Bloc ${i + 1}`;
    const baseId = typeof obj.id === "string" && obj.id.trim() ? slugifyStepId(obj.id, i) : slugifyStepId(name, i);
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId.slice(0, 27)}-${suffix++}`;
    }
    seenIds.add(id);

    const botId = typeof obj.botId === "string" && obj.botId.trim() ? obj.botId.trim() : undefined;
    const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : undefined;

    if (kind === "agent") {
      if (!botId) {
        throw new Error(`Le bloc « ${name} » doit choisir un agent.`);
      }
      if (!prompt) {
        throw new Error(`Le bloc « ${name} » doit avoir des instructions.`);
      }
    }

    if (kind === "transform" && !prompt) {
      throw new Error(`Le bloc Transformation « ${name} » doit contenir un modèle de texte.`);
    }

    let condition: WorkflowStepCondition | undefined;
    if (obj.condition && typeof obj.condition === "object" && !Array.isArray(obj.condition)) {
      const c = obj.condition as Record<string, unknown>;
      const mode = c.mode;
      if (typeof mode === "string" && VALID_CONDITION_MODES.has(mode as WorkflowStepConditionMode)) {
        const value = typeof c.value === "string" ? c.value.trim() : undefined;
        condition = value ? { mode: mode as WorkflowStepConditionMode, value } : { mode: mode as WorkflowStepConditionMode };
      }
    }
    if (kind === "condition" && !condition) {
      condition = { mode: "if_prev_ok" };
    }

    let delaySeconds: number | undefined;
    if (kind === "delay") {
      const rawDelay = Number(obj.delaySeconds ?? 10);
      if (!Number.isFinite(rawDelay) || rawDelay < 1 || rawDelay > MAX_DELAY_SECONDS) {
        throw new Error(`Le bloc Pause « ${name} » doit avoir un délai entre 1 et ${MAX_DELAY_SECONDS} secondes.`);
      }
      delaySeconds = Math.floor(rawDelay);
    }

    let httpMethod: WorkflowHttpMethod | undefined;
    let httpUrl: string | undefined;
    let httpHeaders: Record<string, string> | undefined;
    let httpBody: string | undefined;
    if (kind === "http") {
      const rawMethod = typeof obj.httpMethod === "string" ? obj.httpMethod.trim().toUpperCase() : "GET";
      httpMethod = VALID_HTTP_METHODS.has(rawMethod as WorkflowHttpMethod) ? (rawMethod as WorkflowHttpMethod) : "GET";
      httpUrl = typeof obj.httpUrl === "string" ? obj.httpUrl.trim() : "";
      if (!httpUrl) {
        throw new Error(`Le bloc HTTP « ${name} » doit indiquer une URL.`);
      }
      if (!/^https?:\/\//i.test(httpUrl) && !httpUrl.includes("{{")) {
        throw new Error(`L'URL du bloc HTTP « ${name} » doit commencer par http:// ou https://.`);
      }
      if (obj.httpHeaders && typeof obj.httpHeaders === "object" && !Array.isArray(obj.httpHeaders)) {
        const cleaned: Record<string, string> = {};
        for (const [k, v] of Object.entries(obj.httpHeaders as Record<string, unknown>)) {
          if (k.trim() && typeof v === "string") cleaned[k.trim()] = v;
        }
        if (Object.keys(cleaned).length > 0) httpHeaders = cleaned;
      }
      if (typeof obj.httpBody === "string" && obj.httpBody.trim()) {
        httpBody = obj.httpBody.slice(0, 20_000);
      }
    }

    let command: string | undefined;
    let cwd: string | undefined;
    if (kind === "shell") {
      command = typeof obj.command === "string" ? obj.command.trim() : "";
      if (!command) {
        throw new Error(`Le bloc Commande « ${name} » doit contenir une commande.`);
      }
      command = command.slice(0, 4_000);
      if (typeof obj.cwd === "string" && obj.cwd.trim()) {
        cwd = obj.cwd.trim().slice(0, 500);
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

    let dependsOnBranches: Record<string, WorkflowConditionBranch> | undefined;
    if (obj.dependsOnBranches && typeof obj.dependsOnBranches === "object" && !Array.isArray(obj.dependsOnBranches) && dependsOn && dependsOn.length > 0) {
      const depSet = new Set(dependsOn);
      const cleaned: Record<string, WorkflowConditionBranch> = {};
      for (const [k, v] of Object.entries(obj.dependsOnBranches as Record<string, unknown>)) {
        if (depSet.has(k) && (v === "true" || v === "false")) {
          cleaned[k] = v;
        }
      }
      if (Object.keys(cleaned).length > 0) dependsOnBranches = cleaned;
    }

    const position = normalizePosition(obj.position);

    steps.push({
      id,
      name,
      ...(kind !== "agent" ? { kind } : {}),
      ...(botId ? { botId } : {}),
      ...(prompt ? { prompt: prompt.slice(0, 20_000) } : {}),
      ...(condition && (kind === "condition" || condition.mode !== "always") ? { condition } : {}),
      ...(onError !== "stop" ? { onError } : {}),
      ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
      ...(delaySeconds !== undefined ? { delaySeconds } : {}),
      ...(httpMethod ? { httpMethod } : {}),
      ...(httpUrl ? { httpUrl: httpUrl.slice(0, 2_000) } : {}),
      ...(httpHeaders ? { httpHeaders } : {}),
      ...(httpBody ? { httpBody } : {}),
      ...(command ? { command } : {}),
      ...(cwd ? { cwd } : {}),
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
      ...(dependsOnBranches ? { dependsOnBranches } : {}),
      ...(position ? { position } : {}),
    });
  }

  // Validate dependsOn references and detect cycles
  const validIds = new Set(steps.map((s) => s.id));
  for (const step of steps) {
    if (!step.dependsOn) continue;
    for (const dep of step.dependsOn) {
      if (!validIds.has(dep)) {
        throw new Error(`Le bloc « ${step.name} » dépend d'un bloc inconnu (${dep}).`);
      }
      if (dep === step.id) {
        throw new Error(`Le bloc « ${step.name} » ne peut pas être relié à lui-même.`);
      }
    }
  }
  orderWorkflowSteps(steps);
  return steps;
}

/** Returns true if connecting `fromId -> toId` (`toId` depending on `fromId`) would create a cycle. */
export function wouldCreateCycle(steps: readonly WorkflowStep[], fromId: string, toId: string): boolean {
  if (fromId === toId) return true;
  const byId = new Map(steps.map((s) => [s.id, s]));
  // Check if `fromId` already reaches `toId` backwards via dependsOn (i.e. `toId` is an ancestor of `fromId`)
  const visited = new Set<string>();
  const stack = [fromId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === toId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const step = byId.get(cur);
    for (const dep of step?.dependsOn ?? []) {
      stack.push(dep);
    }
  }
  return false;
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
    throw new Error("Cycle détecté dans les liaisons du workflow.");
  }
  return result;
}

/** Computes a clean left-to-right DAG layout for all steps (Trigger sits at x=48, y=180). */
export function autoLayoutWorkflowSteps(steps: readonly WorkflowStep[]): {
  triggerPosition: WorkflowStepPosition;
  positions: Record<string, WorkflowStepPosition>;
} {
  const hasExplicitDeps = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
  const depthById = new Map<string, number>();

  if (!hasExplicitDeps) {
    // Sequential fallback: chain steps left-to-right
    steps.forEach((s, i) => depthById.set(s.id, i + 1));
  } else {
    let ordered: WorkflowStep[];
    try {
      ordered = orderWorkflowSteps(steps);
    } catch {
      ordered = [...steps];
    }
    for (const step of ordered) {
      const deps = step.dependsOn ?? [];
      if (deps.length === 0) {
        depthById.set(step.id, 1);
      } else {
        let maxParent = 0;
        for (const dep of deps) {
          maxParent = Math.max(maxParent, depthById.get(dep) ?? 1);
        }
        depthById.set(step.id, maxParent + 1);
      }
    }
  }

  const columns = new Map<number, WorkflowStep[]>();
  for (const step of steps) {
    const col = depthById.get(step.id) ?? 1;
    const list = columns.get(col) ?? [];
    list.push(step);
    columns.set(col, list);
  }

  const COL_GAP = 300;
  const ROW_GAP = 164;
  const BASE_X = 48;
  const CENTER_Y = 200;

  const positions: Record<string, WorkflowStepPosition> = {};
  for (const [col, colSteps] of columns.entries()) {
    const totalHeight = (colSteps.length - 1) * ROW_GAP;
    const startY = Math.max(48, Math.round(CENTER_Y - totalHeight / 2));
    colSteps.forEach((step, rowIdx) => {
      positions[step.id] = {
        x: BASE_X + col * COL_GAP,
        y: startY + rowIdx * ROW_GAP,
      };
    });
  }

  return {
    triggerPosition: { x: BASE_X, y: CENTER_Y },
    positions,
  };
}

export function truncateWorkflowOutput(text: string, maxChars = MAX_WORKFLOW_OUTPUT_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

export function interpolateWorkflowTemplate(
  template: string,
  opts: {
    workflowName: string;
    input?: string;
    prevOutput?: string;
    stepOutputs: Record<string, string>;
  },
): string {
  const { workflowName, input = "", prevOutput = "", stepOutputs } = opts;
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, rawKey: string) => {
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
  const rawPrompt = step.prompt ?? "";
  const rendered = interpolateWorkflowTemplate(rawPrompt, { workflowName, input, prevOutput, stepOutputs });

  const header = `[Workflow "${workflowName.replace(/[[\]\s]+/g, " ").trim()}" · Étape ${stepIndex + 1}/${totalSteps} : ${step.name.replace(/[[\]\s]+/g, " ").trim()}]`;
  const hasExplicitPrev = /\{\{\s*(prev|steps\.[a-zA-Z0-9_-]+)\s*\}\}/.test(rawPrompt);
  const carryBlock = !hasExplicitPrev && prevOutput.trim()
    ? `\n\n<previous-step-output>\n${truncateWorkflowOutput(prevOutput, 6_000)}\n</previous-step-output>`
    : "";
  const hasExplicitInput = /\{\{\s*input\s*\}\}/.test(rawPrompt);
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
  const rawNeedle = (condition.value ?? "").trim();
  const rawHaystack = (prevStep.output ?? "").trim();
  const needle = rawNeedle.toLowerCase();
  const haystack = rawHaystack.toLowerCase();
  if (condition.mode === "if_contains") {
    if (!needle || haystack.includes(needle)) return { run: true };
    return { run: false, reason: `Ignorée : le résultat précédent ne contient pas « ${condition.value} ».` };
  }
  if (condition.mode === "if_not_contains") {
    if (!needle || !haystack.includes(needle)) return { run: true };
    return { run: false, reason: `Ignorée : le résultat précédent contient « ${condition.value} ».` };
  }
  if (condition.mode === "equals") {
    if (haystack === needle) return { run: true };
    return { run: false, reason: `Ignorée : le résultat précédent n'est pas égal à « ${condition.value} ».` };
  }
  if (condition.mode === "regex") {
    if (!rawNeedle) return { run: true };
    try {
      const re = new RegExp(rawNeedle, "i");
      if (re.test(rawHaystack)) return { run: true };
      return { run: false, reason: `Ignorée : le résultat précédent ne correspond pas à /${rawNeedle}/.` };
    } catch {
      return { run: false, reason: `Expression régulière invalide : ${rawNeedle}` };
    }
  }
  return { run: true };
}
