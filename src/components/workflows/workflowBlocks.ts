import {
  Bot,
  Globe,
  SlidersHorizontal,
  Split,
  TerminalSquare,
  Timer,
  type GlyphIcon,
} from "@/icons";
import {
  slugifyStepId,
  type WorkflowStep,
  type WorkflowStepKind,
  type WorkflowStepPosition,
} from "../../../shared/workflows";

export interface WorkflowBlockMeta {
  kind: WorkflowStepKind;
  label: string;
  shortLabel: string;
  description: string;
  icon: GlyphIcon;
  badgeCls: string;
  ringCls: string;
  accentBarCls: string;
  strokeColor: string;
}

export const WORKFLOW_BLOCK_LIST: WorkflowBlockMeta[] = [
  {
    kind: "agent",
    label: "Agent IA",
    shortLabel: "Agent",
    description: "Confie une tâche à un de tes bots",
    icon: Bot,
    badgeCls: "bg-accent/15 text-accent",
    ringCls: "ring-accent/40",
    accentBarCls: "bg-accent",
    strokeColor: "var(--color-accent, #6366f1)",
  },
  {
    kind: "condition",
    label: "Condition",
    shortLabel: "Condition",
    description: "Branche Oui / Non selon le résultat",
    icon: Split,
    badgeCls: "bg-amber-500/15 text-amber-500",
    ringCls: "ring-amber-500/40",
    accentBarCls: "bg-amber-500",
    strokeColor: "#f59e0b",
  },
  {
    kind: "transform",
    label: "Transformation",
    shortLabel: "Texte",
    description: "Formate ou fusionne des résultats sans IA",
    icon: SlidersHorizontal,
    badgeCls: "bg-sky-500/15 text-sky-500",
    ringCls: "ring-sky-500/40",
    accentBarCls: "bg-sky-500",
    strokeColor: "#0ea5e9",
  },
  {
    kind: "delay",
    label: "Pause / Délai",
    shortLabel: "Pause",
    description: "Attend un délai avant de continuer",
    icon: Timer,
    badgeCls: "bg-indigo-500/15 text-indigo-400",
    ringCls: "ring-indigo-400/40",
    accentBarCls: "bg-indigo-400",
    strokeColor: "#818cf8",
  },
  {
    kind: "http",
    label: "Requête HTTP",
    shortLabel: "HTTP",
    description: "Appelle une API ou un webhook",
    icon: Globe,
    badgeCls: "bg-emerald-500/15 text-emerald-500",
    ringCls: "ring-emerald-500/40",
    accentBarCls: "bg-emerald-500",
    strokeColor: "#10b981",
  },
  {
    kind: "shell",
    label: "Commande locale",
    shortLabel: "Shell",
    description: "Exécute une commande sur ton Mac",
    icon: TerminalSquare,
    badgeCls: "bg-orange-500/15 text-orange-500",
    ringCls: "ring-orange-500/40",
    accentBarCls: "bg-orange-500",
    strokeColor: "#f97316",
  },
];

export const WORKFLOW_BLOCK_BY_KIND: Record<WorkflowStepKind, WorkflowBlockMeta> = {
  agent: WORKFLOW_BLOCK_LIST[0],
  condition: WORKFLOW_BLOCK_LIST[1],
  transform: WORKFLOW_BLOCK_LIST[2],
  delay: WORKFLOW_BLOCK_LIST[3],
  http: WORKFLOW_BLOCK_LIST[4],
  shell: WORKFLOW_BLOCK_LIST[5],
};

function nextUniqueStepId(base: string, existing: readonly WorkflowStep[]): string {
  const taken = new Set(existing.map((s) => s.id));
  const clean = slugifyStepId(base, existing.length);
  if (!taken.has(clean)) return clean;
  let n = 2;
  while (taken.has(`${clean.slice(0, 27)}-${n}`)) n++;
  return `${clean.slice(0, 27)}-${n}`;
}

export function createDefaultWorkflowBlock(
  kind: WorkflowStepKind,
  existing: readonly WorkflowStep[],
  defaultBotId: string,
  position?: WorkflowStepPosition,
): WorkflowStep {
  const num = existing.length + 1;
  switch (kind) {
    case "condition":
      return {
        id: nextUniqueStepId(`condition-${num}`, existing),
        name: `Condition ${num}`,
        kind: "condition",
        condition: { mode: "if_contains", value: "" },
        ...(position ? { position } : {}),
      };
    case "transform":
      return {
        id: nextUniqueStepId(`transform-${num}`, existing),
        name: `Transformation ${num}`,
        kind: "transform",
        prompt: "{{prev}}",
        ...(position ? { position } : {}),
      };
    case "delay":
      return {
        id: nextUniqueStepId(`pause-${num}`, existing),
        name: `Pause ${num}`,
        kind: "delay",
        delaySeconds: 10,
        ...(position ? { position } : {}),
      };
    case "http":
      return {
        id: nextUniqueStepId(`http-${num}`, existing),
        name: `Requête HTTP ${num}`,
        kind: "http",
        httpMethod: "GET",
        httpUrl: "https://",
        onError: "stop",
        timeoutMinutes: 2,
        ...(position ? { position } : {}),
      };
    case "shell":
      return {
        id: nextUniqueStepId(`shell-${num}`, existing),
        name: `Commande ${num}`,
        kind: "shell",
        command: "echo 'OK'",
        onError: "stop",
        timeoutMinutes: 5,
        ...(position ? { position } : {}),
      };
    case "agent":
    default:
      return {
        id: nextUniqueStepId(`etape-${num}`, existing),
        name: `Agent ${num}`,
        kind: "agent",
        botId: defaultBotId,
        prompt: "",
        onError: "stop",
        timeoutMinutes: 10,
        ...(position ? { position } : {}),
      };
  }
}

export function summarizeStep(step: WorkflowStep, botName?: string): string {
  const kind = step.kind ?? "agent";
  if (kind === "agent") {
    return botName || "Aucun agent";
  }
  if (kind === "condition") {
    const mode = step.condition?.mode ?? "if_prev_ok";
    const val = step.condition?.value?.trim();
    if (mode === "if_prev_ok") return "Si étape précédente OK";
    if (mode === "if_contains") return val ? `Contient « ${val} »` : "Contient…";
    if (mode === "if_not_contains") return val ? `Ne contient pas « ${val} »` : "Ne contient pas…";
    if (mode === "equals") return val ? `Égal à « ${val} »` : "Égal à…";
    if (mode === "regex") return val ? `Regex /${val}/` : "Regex…";
    return "Toujours vrai";
  }
  if (kind === "transform") {
    const preview = (step.prompt ?? "").trim().replace(/\s+/g, " ");
    return preview ? preview.slice(0, 44) : "Modèle de texte…";
  }
  if (kind === "delay") {
    const s = step.delaySeconds ?? 10;
    if (s >= 60 && s % 60 === 0) return `Attendre ${s / 60} min`;
    return `Attendre ${s}s`;
  }
  if (kind === "http") {
    const method = step.httpMethod ?? "GET";
    const url = (step.httpUrl ?? "").replace(/^https?:\/\//i, "");
    return `${method} ${url || "…"}`.slice(0, 44);
  }
  if (kind === "shell") {
    return (step.command ?? "").trim().slice(0, 44) || "Commande shell…";
  }
  return "";
}
