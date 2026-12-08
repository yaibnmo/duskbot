import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  GitBranch,
  LayoutGrid,
  ListChecks,
  Loader2,
  Play,
  Plus,
  Square,
  Trash2,
  X,
  Zap,
} from "@/icons";
import { cn } from "@/lib/cn";
import { api, openThread, useStore, type Bot } from "@/state/store";
import {
  autoLayoutWorkflowSteps,
  getStepKind,
  slugifyStepId,
  wouldCreateCycle,
  type Workflow,
  type WorkflowConditionBranch,
  type WorkflowRun,
  type WorkflowSchedule,
  type WorkflowStep,
  type WorkflowStepConditionMode,
  type WorkflowStepErrorPolicy,
  type WorkflowStepKind,
  type WorkflowStepPosition,
  type WorkflowTrigger,
} from "../../../shared/workflows";
import { createDefaultWorkflowBlock, summarizeStep, WORKFLOW_BLOCK_BY_KIND, WORKFLOW_BLOCK_LIST } from "./workflowBlocks";
import { TRIGGER_NODE_ID, WorkflowCanvas } from "./WorkflowCanvas";
import { WorkflowInspector } from "./WorkflowInspector";

interface DraftWorkflow {
  id: string | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  triggerPosition?: WorkflowStepPosition;
  steps: WorkflowStep[];
  maxConcurrentRuns: number;
}

const WEEKDAY_LABELS: { day: number; short: string }[] = [
  { day: 1, short: "Lun" },
  { day: 2, short: "Mar" },
  { day: 3, short: "Mer" },
  { day: 4, short: "Jeu" },
  { day: 5, short: "Ven" },
  { day: 6, short: "Sam" },
  { day: 0, short: "Dim" },
];

const LOCAL_TZ = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris";
  } catch {
    return "Europe/Paris";
  }
})();

function emptyDraft(defaultBotId: string): DraftWorkflow {
  return {
    id: null,
    name: "Nouveau workflow",
    description: "",
    enabled: true,
    trigger: { type: "manual" },
    triggerPosition: { x: 48, y: 200 },
    steps: [
      {
        id: "etape-1",
        name: "Agent 1",
        kind: "agent",
        botId: defaultBotId,
        prompt: "",
        onError: "stop",
        timeoutMinutes: 10,
        position: { x: 348, y: 200 },
      },
    ],
    maxConcurrentRuns: 1,
  };
}

function toDraft(w: Workflow): DraftWorkflow {
  return {
    id: w.id,
    name: w.name,
    description: w.description ?? "",
    enabled: w.enabled,
    trigger: structuredClone(w.trigger),
    triggerPosition: w.triggerPosition ? { ...w.triggerPosition } : undefined,
    steps: structuredClone(w.steps),
    maxConcurrentRuns: w.maxConcurrentRuns ?? 1,
  };
}

/** Converts an implicit sequential workflow into explicit `dependsOn` edges before editing connections. */
function materializeExplicitDeps(steps: WorkflowStep[]): WorkflowStep[] {
  const hasExplicit = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
  if (hasExplicit) return steps;
  return steps.map((s, idx) => (idx === 0 ? { ...s } : { ...s, dependsOn: [steps[idx - 1].id] }));
}

function formatTriggerLabel(trigger: WorkflowTrigger): string {
  if (trigger.type === "manual") return "Manuel";
  const s = trigger.schedule;
  if (s.type === "daily") {
    const days = s.weekdays.length === 7 ? "Tous les jours" : s.weekdays.length === 5 && !s.weekdays.includes(0) && !s.weekdays.includes(6) ? "Lun–Ven" : `${s.weekdays.length} j/sem`;
    return `${days} à ${s.time}`;
  }
  if (s.type === "interval") {
    if (s.everyMinutes % 60 === 0 && s.everyMinutes >= 60) {
      const h = s.everyMinutes / 60;
      return `Toutes les ${h} h`;
    }
    return `Toutes les ${s.everyMinutes} min`;
  }
  return `Cron · ${s.expression}`;
}

function formatDateTime(ts?: number | null): string {
  if (!ts) return "—";
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}

function formatDuration(start?: number, end?: number): string {
  if (!start || !end) return "";
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

function statusPill(status: WorkflowRun["status"] | WorkflowRun["steps"][number]["status"]) {
  switch (status) {
    case "running":
      return { label: "En cours", cls: "bg-accent/15 text-accent" };
    case "completed":
      return { label: "Terminé", cls: "bg-emerald-500/15 text-emerald-500" };
    case "failed":
      return { label: "Échec", cls: "bg-danger/15 text-danger" };
    case "cancelled":
      return { label: "Annulé", cls: "bg-ink/[0.08] text-ink-secondary" };
    case "skipped":
      return { label: "Ignoré", cls: "bg-amber-500/15 text-amber-500" };
    default:
      return { label: "En attente", cls: "bg-ink/[0.06] text-ink-secondary" };
  }
}

export function WorkflowsView() {
  const { state, dispatch } = useStore();
  const visibleBots = useMemo(() => state.bots.filter((b) => !b.hidden), [state.bots]);
  const defaultBotId = visibleBots[0]?.id ?? "";

  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftWorkflow>(() => emptyDraft(defaultBotId));
  const [viewMode, setViewMode] = useState<"graph" | "list">("graph");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("etape-1");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [runInputOpen, setRunInputOpen] = useState(false);
  const [runInput, setRunInput] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});

  const loadWorkflows = useCallback(async () => {
    try {
      const data = await api<{ workflows: Workflow[]; runs: WorkflowRun[] }>("/api/workflows");
      dispatch({ type: "workflowsHydrated", workflows: data.workflows, runs: data.runs });
      setLoading(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de charger les workflows.");
      setLoading(false);
    }
  }, [dispatch]);

  useEffect(() => {
    void loadWorkflows();
  }, [loadWorkflows]);

  useEffect(() => {
    if (!loading && selectedId === null && !dirty && state.workflows.length > 0 && draft.id === null) {
      const first = state.workflows[0];
      setSelectedId(first.id);
      setDraft(toDraft(first));
      setSelectedNodeId(first.steps[0]?.id ?? TRIGGER_NODE_ID);
    }
  }, [loading, selectedId, dirty, state.workflows, draft.id]);

  useEffect(() => {
    if (draft.id === null && defaultBotId && draft.steps.length === 1 && getStepKind(draft.steps[0]) === "agent" && !draft.steps[0].botId) {
      setDraft((d) => ({ ...d, steps: [{ ...d.steps[0], botId: defaultBotId }] }));
    }
  }, [draft.id, draft.steps, defaultBotId]);

  const selectedWorkflow = useMemo(
    () => (selectedId ? state.workflows.find((w) => w.id === selectedId) ?? null : null),
    [selectedId, state.workflows],
  );

  const workflowRuns = useMemo(
    () => (selectedId ? state.workflowRuns.filter((r) => r.workflowId === selectedId) : state.workflowRuns),
    [selectedId, state.workflowRuns],
  );

  const activeRunForCanvas = useMemo(() => {
    if (inspectedRunId) {
      const found = workflowRuns.find((r) => r.id === inspectedRunId);
      if (found) return found;
    }
    return workflowRuns.find((r) => r.status === "running") ?? null;
  }, [inspectedRunId, workflowRuns]);

  const botNameById = useMemo(() => {
    const map = new Map<string, Bot>();
    for (const b of state.bots) map.set(b.id, b);
    return map;
  }, [state.bots]);

  const selectWorkflow = (w: Workflow) => {
    setSelectedId(w.id);
    setDraft(toDraft(w));
    setSelectedNodeId(w.steps[0]?.id ?? TRIGGER_NODE_ID);
    setInspectedRunId(null);
    setDirty(false);
    setConfirmDelete(false);
    setError(null);
    setNotice(null);
  };

  const startNewWorkflow = () => {
    const fresh = emptyDraft(defaultBotId);
    setSelectedId(null);
    setDraft(fresh);
    setSelectedNodeId(fresh.steps[0]?.id ?? TRIGGER_NODE_ID);
    setInspectedRunId(null);
    setDirty(true);
    setConfirmDelete(false);
    setError(null);
    setNotice(null);
  };

  const updateDraft = (updater: (prev: DraftWorkflow) => DraftWorkflow) => {
    setDraft((prev) => updater(prev));
    setDirty(true);
    setError(null);
    setNotice(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim(),
        enabled: draft.enabled,
        trigger: draft.trigger,
        triggerPosition: draft.triggerPosition,
        steps: draft.steps,
        maxConcurrentRuns: draft.maxConcurrentRuns,
      };
      if (draft.id) {
        const res = await api<{ workflow: Workflow }>(`/api/workflows/${draft.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        dispatch({ type: "workflowPatched", workflow: res.workflow });
        setDraft(toDraft(res.workflow));
        setDirty(false);
        setNotice("Workflow enregistré.");
      } else {
        const res = await api<{ workflow: Workflow }>("/api/workflows", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        dispatch({ type: "workflowPatched", workflow: res.workflow });
        setSelectedId(res.workflow.id);
        setDraft(toDraft(res.workflow));
        setDirty(false);
        setNotice("Workflow créé.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur lors de l'enregistrement.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!draft.id) return;
    setError(null);
    try {
      await api(`/api/workflows/${draft.id}`, { method: "DELETE" });
      dispatch({ type: "workflowDeleted", workflowId: draft.id });
      setConfirmDelete(false);
      const remaining = state.workflows.filter((w) => w.id !== draft.id);
      if (remaining.length > 0) {
        selectWorkflow(remaining[0]);
      } else {
        startNewWorkflow();
        setDirty(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de supprimer ce workflow.");
    }
  };

  const handleRunNow = async () => {
    if (!draft.id) {
      setError("Enregistre d'abord le workflow avant de le lancer.");
      return;
    }
    setRunningNow(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ run: WorkflowRun }>(`/api/workflows/${draft.id}/run`, {
        method: "POST",
        body: JSON.stringify(runInput.trim() ? { input: runInput.trim() } : {}),
      });
      dispatch({ type: "workflowRunPatched", run: res.run });
      setExpandedRuns((prev) => ({ ...prev, [res.run.id]: true }));
      setInspectedRunId(res.run.id);
      setHistoryOpen(true);
      setRunInput("");
      setRunInputOpen(false);
      setNotice("Exécution lancée.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de lancer le workflow.");
    } finally {
      setRunningNow(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    try {
      const res = await api<{ run: WorkflowRun }>(`/api/workflows/runs/${runId}/cancel`, { method: "POST" });
      dispatch({ type: "workflowRunPatched", run: res.run });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible d'annuler l'exécution.");
    }
  };

  const handleToggleEnabledQuick = async (w: Workflow) => {
    try {
      const res = await api<{ workflow: Workflow }>(`/api/workflows/${w.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !w.enabled }),
      });
      dispatch({ type: "workflowPatched", workflow: res.workflow });
      if (draft.id === w.id && !dirty) {
        setDraft(toDraft(res.workflow));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de modifier l'état.");
    }
  };

  // --- Graph & Block editing operations ---

  const addBlock = (kind: WorkflowStepKind) => {
    let createdId = "";
    updateDraft((prev) => {
      const baseSteps = materializeExplicitDeps(prev.steps);
      const layout = autoLayoutWorkflowSteps(baseSteps);
      const selectedStep = selectedNodeId && selectedNodeId !== TRIGGER_NODE_ID
        ? baseSteps.find((s) => s.id === selectedNodeId)
        : undefined;

      let pos: WorkflowStepPosition;
      let dependsOn: string[] | undefined;
      let dependsOnBranches: Record<string, WorkflowConditionBranch> | undefined;

      if (selectedStep) {
        const parentPos = selectedStep.position ?? layout.positions[selectedStep.id] ?? { x: 348, y: 200 };
        const existingChildren = baseSteps.filter((s) => s.dependsOn?.includes(selectedStep.id));
        pos = {
          x: parentPos.x + 300,
          y: parentPos.y + existingChildren.length * 156,
        };
        dependsOn = [selectedStep.id];
        if (getStepKind(selectedStep) === "condition") {
          const hasTrue = existingChildren.some((c) => c.dependsOnBranches?.[selectedStep.id] === "true");
          dependsOnBranches = { [selectedStep.id]: hasTrue ? "false" : "true" };
        }
      } else {
        const last = baseSteps[baseSteps.length - 1];
        const lastPos = last ? (last.position ?? layout.positions[last.id] ?? { x: 348, y: 200 }) : { x: 48, y: 200 };
        pos = { x: lastPos.x + 300, y: lastPos.y };
        if (selectedNodeId !== TRIGGER_NODE_ID && last) {
          dependsOn = [last.id];
        }
      }

      const newBlock = createDefaultWorkflowBlock(kind, baseSteps, defaultBotId, pos);
      if (dependsOn) newBlock.dependsOn = dependsOn;
      if (dependsOnBranches) newBlock.dependsOnBranches = dependsOnBranches;
      createdId = newBlock.id;
      return { ...prev, steps: [...baseSteps, newBlock] };
    });
    if (createdId) setSelectedNodeId(createdId);
  };

  const updateStepById = (stepId: string, patch: Partial<WorkflowStep>) => {
    updateDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)),
    }));
  };

  const moveStepPosition = (stepId: string, pos: WorkflowStepPosition) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((s) => (s.id === stepId ? { ...s, position: pos } : s)),
    }));
    setDirty(true);
  };

  const moveTriggerPosition = (pos: WorkflowStepPosition) => {
    setDraft((prev) => ({ ...prev, triggerPosition: pos }));
    setDirty(true);
  };

  const connectNodes = (fromId: string, toId: string, branch?: WorkflowConditionBranch) => {
    updateDraft((prev) => {
      const steps = materializeExplicitDeps(prev.steps);
      if (fromId === TRIGGER_NODE_ID) {
        // Connect directly to Trigger => clear upstream dependencies on toId
        return {
          ...prev,
          steps: steps.map((s) =>
            s.id === toId ? { ...s, dependsOn: undefined, dependsOnBranches: undefined } : s,
          ),
        };
      }
      if (wouldCreateCycle(steps, fromId, toId)) return prev;
      return {
        ...prev,
        steps: steps.map((s) => {
          if (s.id !== toId) return s;
          const nextDeps = s.dependsOn ? [...new Set([...s.dependsOn, fromId])] : [fromId];
          const nextBranches = { ...s.dependsOnBranches };
          if (branch) nextBranches[fromId] = branch;
          else delete nextBranches[fromId];
          return {
            ...s,
            dependsOn: nextDeps,
            dependsOnBranches: Object.keys(nextBranches).length > 0 ? nextBranches : undefined,
          };
        }),
      };
    });
  };

  const disconnectNodes = (fromId: string, toId: string) => {
    updateDraft((prev) => {
      const steps = materializeExplicitDeps(prev.steps);
      return {
        ...prev,
        steps: steps.map((s) => {
          if (s.id !== toId) return s;
          const nextDeps = (s.dependsOn ?? []).filter((d) => d !== fromId);
          const nextBranches = { ...s.dependsOnBranches };
          delete nextBranches[fromId];
          return {
            ...s,
            dependsOn: nextDeps.length > 0 ? nextDeps : undefined,
            dependsOnBranches: Object.keys(nextBranches).length > 0 ? nextBranches : undefined,
          };
        }),
      };
    });
  };

  const duplicateStepById = (stepId: string) => {
    let dupId = "";
    updateDraft((prev) => {
      const target = prev.steps.find((s) => s.id === stepId);
      if (!target) return prev;
      const taken = new Set(prev.steps.map((s) => s.id));
      const base = slugifyStepId(`${target.id}-copie`, prev.steps.length);
      let id = base;
      let n = 2;
      while (taken.has(id)) id = `${base.slice(0, 27)}-${n++}`;
      dupId = id;
      const pos = target.position ? { x: target.position.x + 32, y: target.position.y + 136 } : undefined;
      const copy: WorkflowStep = {
        ...structuredClone(target),
        id,
        name: `${target.name} (copie)`,
        ...(pos ? { position: pos } : {}),
      };
      return { ...prev, steps: [...prev.steps, copy] };
    });
    if (dupId) setSelectedNodeId(dupId);
  };

  const deleteStepById = (stepId: string) => {
    updateDraft((prev) => {
      if (prev.steps.length <= 1) return prev;
      const filtered = prev.steps
        .filter((s) => s.id !== stepId)
        .map((s) => {
          if (!s.dependsOn?.includes(stepId)) return s;
          const nextDeps = s.dependsOn.filter((d) => d !== stepId);
          const nextBranches = { ...s.dependsOnBranches };
          delete nextBranches[stepId];
          return {
            ...s,
            dependsOn: nextDeps.length > 0 ? nextDeps : undefined,
            dependsOnBranches: Object.keys(nextBranches).length > 0 ? nextBranches : undefined,
          };
        });
      return { ...prev, steps: filtered };
    });
    setSelectedNodeId((cur) => (cur === stepId ? null : cur));
  };

  const handleAutoLayout = () => {
    updateDraft((prev) => {
      const { triggerPosition, positions } = autoLayoutWorkflowSteps(prev.steps);
      return {
        ...prev,
        triggerPosition,
        steps: prev.steps.map((s) => ({ ...s, position: positions[s.id] ?? s.position })),
      };
    });
  };

  // List-mode helpers
  const moveStepOrder = (index: number, delta: -1 | 1) => {
    updateDraft((prev) => {
      const next = index + delta;
      if (next < 0 || next >= prev.steps.length) return prev;
      const copy = [...prev.steps];
      const [item] = copy.splice(index, 1);
      copy.splice(next, 0, item);
      return { ...prev, steps: copy };
    });
  };

  const setTriggerMode = (mode: "manual" | "schedule") => {
    updateDraft((prev) => ({
      ...prev,
      trigger:
        mode === "manual"
          ? { type: "manual" }
          : {
              type: "schedule",
              schedule: { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5], timeZone: LOCAL_TZ },
            },
    }));
  };

  const setScheduleKind = (kind: WorkflowSchedule["type"]) => {
    updateDraft((prev) => {
      if (kind === "daily") {
        return { ...prev, trigger: { type: "schedule", schedule: { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5], timeZone: LOCAL_TZ } } };
      }
      if (kind === "interval") {
        return { ...prev, trigger: { type: "schedule", schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() } } };
      }
      return { ...prev, trigger: { type: "schedule", schedule: { type: "cron", expression: "0 9 * * 1-5", timeZone: LOCAL_TZ } } };
    });
  };

  const runningCount = workflowRuns.filter((r) => r.status === "running").length;

  return (
    <div data-workflows-view className="flex min-h-0 min-w-0 flex-1 bg-app text-ink">
      {/* Left column: workflow list */}
      <aside className="flex w-[248px] shrink-0 flex-col border-r border-edge bg-app">
        <div className="flex items-center justify-between gap-2 border-b border-edge px-3.5 py-3">
          <div className="flex items-center gap-2">
            <GitBranch size={15} className="text-ink-secondary" />
            <h1 className="text-[13.5px] font-semibold text-ink">Workflows</h1>
          </div>
          <button
            type="button"
            onClick={startNewWorkflow}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-ink/[0.08] px-2 text-[12px] font-medium text-ink transition-colors hover:bg-ink/[0.14]"
          >
            <Plus size={13} />
            Nouveau
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-[13px] text-ink-secondary">
              <Loader2 size={15} className="mr-2 animate-spin" />
              Chargement…
            </div>
          ) : state.workflows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-edge p-4 text-center">
              <p className="text-[13px] font-medium text-ink">Aucun workflow</p>
              <p className="mt-1 text-[12px] text-ink-secondary">
                Assemble des blocs visuellement et relie tes bots.
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {state.workflows.map((w) => {
                const active = selectedId === w.id;
                const isRunning = state.workflowRuns.some((r) => r.workflowId === w.id && r.status === "running");
                return (
                  <div
                    key={w.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => selectWorkflow(w)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        selectWorkflow(w);
                      }
                    }}
                    className={cn(
                      "group flex cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 transition-colors",
                      active ? "bg-ink/[0.09] text-ink" : "hover:bg-ink/[0.05] text-ink",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          isRunning ? "animate-pulse bg-accent" : w.enabled ? "bg-emerald-500" : "bg-ink-secondary/40",
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{w.name}</span>
                      <button
                        type="button"
                        title={w.enabled ? "Mettre en pause" : "Activer"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleEnabledQuick(w);
                        }}
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] font-medium transition-opacity",
                          w.enabled
                            ? "bg-emerald-500/15 text-emerald-500 opacity-80 group-hover:opacity-100"
                            : "bg-ink/[0.08] text-ink-secondary",
                        )}
                      >
                        {w.enabled ? "Actif" : "Pause"}
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-ink-secondary">
                      <span className="truncate">{formatTriggerLabel(w.trigger)}</span>
                      <span className="shrink-0 tabular-nums">{w.steps.length} bloc{w.steps.length > 1 ? "s" : ""}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Workspace */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Top Header Bar */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-app px-4 py-2.5">
          <div className="flex min-w-[200px] flex-1 flex-col">
            <input
              type="text"
              value={draft.name}
              onChange={(e) => updateDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder="Nom du workflow"
              className="w-full rounded bg-transparent text-[15px] font-semibold text-ink outline-none placeholder:text-ink-secondary/60 focus:bg-ink/[0.04] focus:px-1.5"
            />
            <input
              type="text"
              value={draft.description}
              onChange={(e) => updateDraft((d) => ({ ...d, description: e.target.value }))}
              placeholder="Description courte (optionnel)…"
              className="w-full rounded bg-transparent text-[12px] text-ink-secondary outline-none placeholder:text-ink-secondary/50 focus:bg-ink/[0.04] focus:px-1.5"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* View Mode Switcher */}
            <div className="inline-flex rounded-lg border border-edge bg-card p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("graph")}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors",
                  viewMode === "graph" ? "bg-ink/[0.11] text-ink" : "text-ink-secondary hover:text-ink",
                )}
              >
                <LayoutGrid size={12} />
                Graphe
              </button>
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors",
                  viewMode === "list" ? "bg-ink/[0.11] text-ink" : "text-ink-secondary hover:text-ink",
                )}
              >
                <ListChecks size={12} />
                Liste
              </button>
            </div>

            {/* History Drawer Toggle */}
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors",
                historyOpen ? "border-accent bg-accent/10 text-accent" : "border-edge bg-card text-ink-secondary hover:text-ink",
              )}
            >
              <Clock size={12} />
              Historique
              {runningCount > 0 ? (
                <span className="inline-flex size-4 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-white">
                  {runningCount}
                </span>
              ) : workflowRuns.length > 0 ? (
                <span className="text-[11px] tabular-nums opacity-75">({workflowRuns.length})</span>
              ) : null}
            </button>

            <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-edge bg-card px-2 text-[11.5px] text-ink">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => updateDraft((d) => ({ ...d, enabled: e.target.checked }))}
                className="accent-[var(--color-accent)]"
              />
              Actif
            </label>

            {draft.id && (
              <button
                type="button"
                disabled={runningNow}
                onClick={() => setRunInputOpen((v) => !v)}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {runningNow ? <Loader2 size={13} className="animate-spin" /> : <Play size={12} />}
                Lancer
              </button>
            )}

            <button
              type="button"
              disabled={saving || (!dirty && draft.id !== null)}
              onClick={() => void handleSave()}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[12px] font-medium transition-colors disabled:opacity-45",
                dirty || draft.id === null
                  ? "bg-ink text-app hover:opacity-90"
                  : "border border-edge bg-card text-ink-secondary",
              )}
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              {draft.id ? "Enregistrer" : "Créer"}
            </button>

            {draft.id && !confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                title="Supprimer ce workflow"
                className="inline-flex size-7 items-center justify-center rounded-md border border-edge bg-card text-ink-secondary transition-colors hover:border-danger/40 hover:text-danger"
              >
                <Trash2 size={13} />
              </button>
            )}
            {draft.id && confirmDelete && (
              <div className="flex items-center gap-1 rounded-md border border-danger/40 bg-danger/10 px-2 py-0.5 text-[11.5px]">
                <span className="text-danger">Supprimer ?</span>
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  className="rounded bg-danger px-1.5 py-0.5 text-[11px] font-medium text-white"
                >
                  Oui
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded px-1 py-0.5 text-[11px] text-ink-secondary hover:text-ink"
                >
                  Non
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Optional run input & alerts banner */}
        {(runInputOpen || error || notice) && (
          <div className="space-y-2 border-b border-edge bg-card/60 px-4 py-2.5">
            {runInputOpen && draft.id && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-ink">
                    Entrée optionnelle (<code className="text-[11px] text-ink-secondary">{"{{input}}"}</code>)
                  </span>
                  <button
                    type="button"
                    onClick={() => setRunInputOpen(false)}
                    className="text-[11.5px] text-ink-secondary hover:text-ink"
                  >
                    Fermer
                  </button>
                </div>
                <div className="flex items-start gap-2">
                  <textarea
                    rows={2}
                    value={runInput}
                    onChange={(e) => setRunInput(e.target.value)}
                    placeholder="Ex : sujet, lien, consigne spécifique… (laisse vide pour lancer tel quel)"
                    className="min-w-0 flex-1 resize-y rounded-lg border border-edge bg-app px-3 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={runningNow}
                    onClick={() => void handleRunNow()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {runningNow ? <Loader2 size={13} className="animate-spin" /> : <Play size={12} />}
                    Démarrer
                  </button>
                </div>
              </div>
            )}
            {error && (
              <div role="alert" className="flex items-center justify-between rounded-lg border border-danger/30 bg-danger/10 px-3 py-1.5 text-[12.5px] text-danger">
                <span>{error}</span>
                <button type="button" onClick={() => setError(null)} className="ms-2 opacity-70 hover:opacity-100">
                  <X size={13} />
                </button>
              </div>
            )}
            {notice && (
              <div role="status" className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[12.5px] text-emerald-500">
                <span>{notice}</span>
                <button type="button" onClick={() => setNotice(null)} className="ms-2 opacity-70 hover:opacity-100">
                  <X size={13} />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Main Content Area: Visual Graph OR Classic List */}
        {viewMode === "graph" ? (
          <div className="flex min-h-0 flex-1">
            <WorkflowCanvas
              trigger={draft.trigger}
              triggerLabel={formatTriggerLabel(draft.trigger)}
              enabled={draft.enabled}
              triggerPosition={draft.triggerPosition}
              steps={draft.steps}
              selectedNodeId={selectedNodeId}
              activeRun={activeRunForCanvas}
              botNameById={botNameById}
              onSelectNode={setSelectedNodeId}
              onMoveTrigger={moveTriggerPosition}
              onMoveStep={moveStepPosition}
              onConnect={connectNodes}
              onDisconnect={disconnectNodes}
              onAddBlock={addBlock}
              onAutoLayout={handleAutoLayout}
              onDeleteStep={deleteStepById}
            />
            <WorkflowInspector
              selectedNodeId={selectedNodeId}
              trigger={draft.trigger}
              nextRunLabel={
                selectedWorkflow?.nextRunAt && draft.trigger.type === "schedule" && draft.enabled
                  ? formatDateTime(selectedWorkflow.nextRunAt)
                  : undefined
              }
              steps={draft.steps}
              visibleBots={visibleBots}
              onClose={() => setSelectedNodeId(null)}
              onChangeTrigger={(trigger) => updateDraft((d) => ({ ...d, trigger }))}
              onUpdateStep={updateStepById}
              onDuplicateStep={duplicateStepById}
              onDeleteStep={deleteStepById}
              onDisconnect={disconnectNodes}
            />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[840px] flex-col gap-5 px-6 py-5">
              {/* Trigger card */}
              <section className="rounded-xl border border-edge bg-card p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock size={15} className="text-ink-secondary" />
                    <h2 className="text-[13px] font-semibold text-ink">Déclencheur</h2>
                  </div>
                  {selectedWorkflow?.nextRunAt && draft.trigger.type === "schedule" && draft.enabled && (
                    <span className="text-[12px] text-ink-secondary">
                      Prochain lancement : {formatDateTime(selectedWorkflow.nextRunAt)}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTriggerMode("manual")}
                    className={cn(
                      "rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors",
                      draft.trigger.type === "manual"
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-edge bg-app text-ink-secondary hover:text-ink",
                    )}
                  >
                    Manuel (ou par un bot)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTriggerMode("schedule")}
                    className={cn(
                      "rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors",
                      draft.trigger.type === "schedule"
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-edge bg-app text-ink-secondary hover:text-ink",
                    )}
                  >
                    Planifié (routine)
                  </button>
                </div>

                {draft.trigger.type === "schedule" && (
                  <div className="mt-3 space-y-3 border-t border-edge pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {(["daily", "interval", "cron"] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => setScheduleKind(kind)}
                          className={cn(
                            "rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors",
                            draft.trigger.type === "schedule" && draft.trigger.schedule.type === kind
                              ? "bg-ink/[0.12] text-ink"
                              : "text-ink-secondary hover:bg-ink/[0.06] hover:text-ink",
                          )}
                        >
                          {kind === "daily" ? "Quotidien / Hebdo" : kind === "interval" ? "Intervalle" : "Cron"}
                        </button>
                      ))}
                    </div>

                    {draft.trigger.schedule.type === "daily" && (
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
                          Heure
                          <input
                            type="time"
                            value={draft.trigger.schedule.time}
                            onChange={(e) => {
                              const time = e.target.value;
                              updateDraft((d) =>
                                d.trigger.type === "schedule" && d.trigger.schedule.type === "daily"
                                  ? { ...d, trigger: { type: "schedule", schedule: { ...d.trigger.schedule, time } } }
                                  : d,
                              );
                            }}
                            className="rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink"
                          />
                        </label>
                        <div className="flex items-center gap-1">
                          {WEEKDAY_LABELS.map(({ day, short }) => {
                            const checked = draft.trigger.type === "schedule" && draft.trigger.schedule.type === "daily" && draft.trigger.schedule.weekdays.includes(day);
                            return (
                              <button
                                key={day}
                                type="button"
                                onClick={() => {
                                  updateDraft((d) => {
                                    if (d.trigger.type !== "schedule" || d.trigger.schedule.type !== "daily") return d;
                                    const cur = d.trigger.schedule.weekdays;
                                    const next = cur.includes(day) ? cur.filter((x) => x !== day) : [...cur, day].sort((a, b) => a - b);
                                    if (next.length === 0) return d;
                                    return { ...d, trigger: { type: "schedule", schedule: { ...d.trigger.schedule, weekdays: next } } };
                                  });
                                }}
                                className={cn(
                                  "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                                  checked ? "bg-accent text-white" : "border border-edge bg-app text-ink-secondary hover:text-ink",
                                )}
                              >
                                {short}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {draft.trigger.schedule.type === "interval" && (
                      <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
                        Toutes les
                        <input
                          type="number"
                          min={5}
                          max={43200}
                          value={draft.trigger.schedule.everyMinutes}
                          onChange={(e) => {
                            const everyMinutes = Math.max(5, Number(e.target.value) || 5);
                            updateDraft((d) =>
                              d.trigger.type === "schedule" && d.trigger.schedule.type === "interval"
                                ? { ...d, trigger: { type: "schedule", schedule: { ...d.trigger.schedule, everyMinutes } } }
                                : d,
                            );
                          }}
                          className="w-24 rounded-md border border-edge bg-app px-2 py-1 text-[12px] tabular-nums text-ink"
                        />
                        minutes
                      </label>
                    )}

                    {draft.trigger.schedule.type === "cron" && (
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
                          Expression
                          <input
                            type="text"
                            value={draft.trigger.schedule.expression}
                            onChange={(e) => {
                              const expression = e.target.value;
                              updateDraft((d) =>
                                d.trigger.type === "schedule" && d.trigger.schedule.type === "cron"
                                  ? { ...d, trigger: { type: "schedule", schedule: { ...d.trigger.schedule, expression } } }
                                  : d,
                              );
                            }}
                            placeholder="0 9 * * 1-5"
                            className="w-40 rounded-md border border-edge bg-app px-2.5 py-1 font-mono text-[12px] text-ink"
                          />
                        </label>
                        <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
                          Fuseau IANA
                          <input
                            type="text"
                            value={draft.trigger.schedule.timeZone}
                            onChange={(e) => {
                              const timeZone = e.target.value;
                              updateDraft((d) =>
                                d.trigger.type === "schedule" && d.trigger.schedule.type === "cron"
                                  ? { ...d, trigger: { type: "schedule", schedule: { ...d.trigger.schedule, timeZone } } }
                                  : d,
                              );
                            }}
                            placeholder="Europe/Paris"
                            className="w-44 rounded-md border border-edge bg-app px-2.5 py-1 text-[12px] text-ink"
                          />
                        </label>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Blocks list */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Zap size={15} className="text-ink-secondary" />
                    <h2 className="text-[13px] font-semibold text-ink">Blocs ({draft.steps.length})</h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {WORKFLOW_BLOCK_LIST.map((m) => (
                      <button
                        key={m.kind}
                        type="button"
                        onClick={() => addBlock(m.kind)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-edge bg-card px-2 text-[11.5px] font-medium text-ink hover:bg-ink/[0.06]"
                      >
                        <Plus size={12} />
                        {m.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {draft.steps.map((step, index) => {
                    const kind = getStepKind(step);
                    const meta = WORKFLOW_BLOCK_BY_KIND[kind];
                    const Icon = meta.icon;
                    const botName = step.botId ? botNameById.get(step.botId)?.name : undefined;
                    const condMode: WorkflowStepConditionMode = step.condition?.mode ?? "always";
                    return (
                      <div key={step.id} className="rounded-xl border border-edge bg-card p-3.5">
                        <div className="mb-2.5 flex flex-wrap items-center gap-2">
                          <span className={cn("inline-flex size-6 items-center justify-center rounded-lg", meta.badgeCls)}>
                            <Icon size={13} />
                          </span>
                          <span className="text-[11px] font-semibold uppercase text-ink-secondary">{meta.shortLabel}</span>
                          <input
                            type="text"
                            value={step.name}
                            onChange={(e) => updateStepById(step.id, { name: e.target.value })}
                            className="min-w-[140px] flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] font-semibold text-ink outline-none focus:border-edge focus:bg-app"
                          />
                          <code className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary">
                            {`{{steps.${step.id}}}`}
                          </code>
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => moveStepOrder(index, -1)}
                              className="rounded p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink disabled:opacity-30"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              disabled={index === draft.steps.length - 1}
                              onClick={() => moveStepOrder(index, 1)}
                              className="rounded p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink disabled:opacity-30"
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              type="button"
                              disabled={draft.steps.length <= 1}
                              onClick={() => deleteStepById(step.id)}
                              className="rounded p-1 text-ink-secondary hover:bg-danger/10 hover:text-danger disabled:opacity-30"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>

                        {kind === "agent" ? (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <select
                                value={step.botId ?? ""}
                                onChange={(e) => updateStepById(step.id, { botId: e.target.value })}
                                className="rounded-md border border-edge bg-app px-2.5 py-1 text-[12px] font-medium text-ink"
                              >
                                {visibleBots.map((b) => (
                                  <option key={b.id} value={b.id}>
                                    {b.name}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={step.onError ?? "stop"}
                                onChange={(e) => updateStepById(step.id, { onError: e.target.value as WorkflowStepErrorPolicy })}
                                className="rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink"
                              >
                                <option value="stop">Si échec : Arrêter</option>
                                <option value="continue">Si échec : Continuer</option>
                              </select>
                            </div>
                            <textarea
                              rows={2}
                              value={step.prompt ?? ""}
                              onChange={(e) => updateStepById(step.id, { prompt: e.target.value })}
                              placeholder="Instructions pour cet agent…"
                              className="w-full resize-y rounded-lg border border-edge bg-app px-3 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                            />
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2 text-[12px] text-ink-secondary">
                            <span className="truncate">
                              {summarizeStep(step, botName)}
                              {kind === "condition" && condMode !== "always" ? "" : ""}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedNodeId(step.id);
                                setViewMode("graph");
                              }}
                              className="shrink-0 text-[11.5px] font-medium text-accent hover:underline"
                            >
                              Éditer dans le graphe
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        )}

        {/* Collapsible Run History Drawer */}
        {historyOpen && (
          <section className="flex max-h-[280px] shrink-0 flex-col border-t border-edge bg-card">
            <div className="flex items-center justify-between border-b border-edge px-4 py-2">
              <div className="flex items-center gap-2">
                <h2 className="text-[12.5px] font-semibold text-ink">
                  Historique des exécutions ({workflowRuns.length})
                </h2>
                {inspectedRunId && (
                  <button
                    type="button"
                    onClick={() => setInspectedRunId(null)}
                    className="rounded bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
                  >
                    Masquer l'aperçu sur le graphe
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {workflowRuns.length === 0 ? (
                <div className="rounded-lg border border-dashed border-edge p-3 text-center text-[12.5px] text-ink-secondary">
                  Aucune exécution enregistrée pour le moment.
                </div>
              ) : (
                <div className="space-y-2">
                  {workflowRuns.map((run) => {
                    const pill = statusPill(run.status);
                    const expanded = Boolean(expandedRuns[run.id]);
                    const duration = formatDuration(run.startedAt, run.finishedAt);
                    const isOnCanvas = activeRunForCanvas?.id === run.id;
                    return (
                      <div
                        key={run.id}
                        className={cn(
                          "rounded-lg border bg-app",
                          isOnCanvas ? "border-accent/50" : "border-edge",
                        )}
                      >
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setExpandedRuns((prev) => ({ ...prev, [run.id]: !prev[run.id] }));
                            setInspectedRunId(run.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setExpandedRuns((prev) => ({ ...prev, [run.id]: !prev[run.id] }));
                              setInspectedRunId(run.id);
                            }
                          }}
                          className="flex cursor-pointer items-center gap-2 px-3 py-2"
                        >
                          {expanded ? <ChevronDown size={13} className="text-ink-secondary" /> : <ChevronRight size={13} className="text-ink-secondary" />}
                          <span className={cn("rounded-full px-2 py-0.5 text-[10.5px] font-medium", pill.cls)}>
                            {pill.label}
                          </span>
                          <span className="text-[12px] font-medium text-ink">
                            {run.triggerSource === "manual" ? "Manuel" : run.triggerSource === "schedule" ? "Planifié" : "Bot"}
                          </span>
                          <span className="text-[11.5px] text-ink-secondary">{formatDateTime(run.createdAt)}</span>
                          {duration && <span className="text-[11px] tabular-nums text-ink-secondary">({duration})</span>}
                          {run.error && <span className="min-w-0 flex-1 truncate text-[11.5px] text-danger">{run.error}</span>}
                          {run.status === "running" && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleCancelRun(run.id);
                              }}
                              className="ms-auto inline-flex items-center gap-1 rounded border border-danger/30 bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger hover:bg-danger/20"
                            >
                              <Square size={10} />
                              Arrêter
                            </button>
                          )}
                        </div>

                        {expanded && (
                          <div className="space-y-1.5 border-t border-edge px-3 py-2.5">
                            {run.steps.map((s, idx) => {
                              const sp = statusPill(s.status);
                              const stepBot = s.botId ? botNameById.get(s.botId) : undefined;
                              return (
                                <div key={`${s.stepId}-${idx}`} className="rounded-md border border-edge bg-card p-2.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[11px] font-semibold tabular-nums text-ink-secondary">#{idx + 1}</span>
                                    <span className="text-[12px] font-medium text-ink">{s.stepName}</span>
                                    {s.botId && <span className="text-[11px] text-ink-secondary">· {s.botName ?? stepBot?.name ?? s.botId}</span>}
                                    <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium", sp.cls)}>{sp.label}</span>
                                    {s.branchResult !== undefined && (
                                      <span
                                        className={cn(
                                          "rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white",
                                          s.branchResult ? "bg-emerald-500" : "bg-amber-500",
                                        )}
                                      >
                                        {s.branchResult ? "Oui" : "Non"}
                                      </span>
                                    )}
                                    {s.threadId && stepBot && (
                                      <button
                                        type="button"
                                        onClick={() => openThread(dispatch, { botId: stepBot.id, threadId: s.threadId! }, state)}
                                        className="ms-auto inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                                      >
                                        Ouvrir le fil
                                        <ExternalLink size={11} />
                                      </button>
                                    )}
                                  </div>
                                  {s.error && <p className="mt-1 text-[11.5px] text-danger">{s.error}</p>}
                                  {s.output && (
                                    <pre className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded bg-app p-2 font-sans text-[11.5px] text-ink">
                                      {s.output}
                                    </pre>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
