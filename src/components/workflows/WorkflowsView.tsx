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
  Loader2,
  Play,
  Plus,
  Square,
  Trash2,
  Zap,
} from "@/icons";
import { cn } from "@/lib/cn";
import { api, openThread, useStore, type Bot } from "@/state/store";
import {
  slugifyStepId,
  type Workflow,
  type WorkflowRun,
  type WorkflowSchedule,
  type WorkflowStep,
  type WorkflowStepConditionMode,
  type WorkflowStepErrorPolicy,
  type WorkflowTrigger,
} from "../../../shared/workflows";

interface DraftWorkflow {
  id: string | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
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
    steps: [
      {
        id: "etape-1",
        name: "Étape 1",
        botId: defaultBotId,
        prompt: "",
        onError: "stop",
        timeoutMinutes: 10,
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
    steps: structuredClone(w.steps),
    maxConcurrentRuns: w.maxConcurrentRuns ?? 1,
  };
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
      return { label: "Ignorée", cls: "bg-amber-500/15 text-amber-500" };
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

  // Select first workflow automatically on initial load if none selected and not editing a new one
  useEffect(() => {
    if (!loading && selectedId === null && !dirty && state.workflows.length > 0 && draft.id === null) {
      const first = state.workflows[0];
      setSelectedId(first.id);
      setDraft(toDraft(first));
    }
  }, [loading, selectedId, dirty, state.workflows, draft.id]);

  // Keep default bot populated for brand-new draft when bots finish loading
  useEffect(() => {
    if (draft.id === null && defaultBotId && draft.steps.length === 1 && !draft.steps[0].botId) {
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

  const botNameById = useMemo(() => {
    const map = new Map<string, Bot>();
    for (const b of state.bots) map.set(b.id, b);
    return map;
  }, [state.bots]);

  const selectWorkflow = (w: Workflow) => {
    setSelectedId(w.id);
    setDraft(toDraft(w));
    setDirty(false);
    setConfirmDelete(false);
    setError(null);
    setNotice(null);
  };

  const startNewWorkflow = () => {
    setSelectedId(null);
    setDraft(emptyDraft(defaultBotId));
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

  const addStep = () => {
    updateDraft((prev) => {
      const idx = prev.steps.length;
      const step: WorkflowStep = {
        id: slugifyStepId(`etape-${idx + 1}`, idx),
        name: `Étape ${idx + 1}`,
        botId: defaultBotId,
        prompt: "",
        onError: "stop",
        timeoutMinutes: 10,
      };
      return { ...prev, steps: [...prev.steps, step] };
    });
  };

  const updateStep = (index: number, patch: Partial<WorkflowStep>) => {
    updateDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((s, i) => (i === index ? { ...s, ...patch } : s)),
    }));
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    updateDraft((prev) => {
      const next = index + delta;
      if (next < 0 || next >= prev.steps.length) return prev;
      const copy = [...prev.steps];
      const [item] = copy.splice(index, 1);
      copy.splice(next, 0, item);
      return { ...prev, steps: copy };
    });
  };

  const removeStep = (index: number) => {
    updateDraft((prev) => {
      if (prev.steps.length <= 1) return prev;
      return { ...prev, steps: prev.steps.filter((_, i) => i !== index) };
    });
  };

  const insertToken = (index: number, token: string) => {
    updateDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((s, i) =>
        i === index ? { ...s, prompt: s.prompt ? `${s.prompt}${s.prompt.endsWith(" ") || s.prompt.endsWith("\n") ? "" : " "}${token}` : token } : s,
      ),
    }));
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

  return (
    <div data-workflows-view className="flex min-h-0 min-w-0 flex-1 bg-app text-ink">
      {/* Left column: workflow list */}
      <aside className="flex w-[268px] shrink-0 flex-col border-r border-edge bg-app">
        <div className="flex items-center justify-between gap-2 border-b border-edge px-4 py-3">
          <div className="flex items-center gap-2">
            <GitBranch size={16} className="text-ink-secondary" />
            <h1 className="text-[14px] font-semibold text-ink">Workflows</h1>
          </div>
          <button
            type="button"
            onClick={startNewWorkflow}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-ink/[0.08] px-2.5 text-[12px] font-medium text-ink transition-colors hover:bg-ink/[0.14]"
          >
            <Plus size={14} />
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
                Enchaîne tes bots automatiquement ou à la demande.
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
                      "group flex cursor-pointer flex-col gap-1 rounded-lg px-3 py-2.5 transition-colors",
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
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{w.name}</span>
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
                      <span className="shrink-0 tabular-nums">{w.steps.length} étape{w.steps.length > 1 ? "s" : ""}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Right column: editor + run history */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-6 py-5">
          {/* Header & actions */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-edge pb-4">
            <div className="min-w-[240px] flex-1 space-y-1.5">
              <input
                type="text"
                value={draft.name}
                onChange={(e) => updateDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder="Nom du workflow"
                className="w-full rounded-md bg-transparent text-[18px] font-semibold text-ink outline-none placeholder:text-ink-secondary/60 focus:bg-ink/[0.04] focus:px-2"
              />
              <input
                type="text"
                value={draft.description}
                onChange={(e) => updateDraft((d) => ({ ...d, description: e.target.value }))}
                placeholder="Description courte (optionnel)…"
                className="w-full rounded-md bg-transparent text-[13px] text-ink-secondary outline-none placeholder:text-ink-secondary/50 focus:bg-ink/[0.04] focus:px-2"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-edge bg-card px-2.5 py-1.5 text-[12px] text-ink">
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
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {runningNow ? <Loader2 size={14} className="animate-spin" /> : <Play size={13} />}
                  Lancer
                </button>
              )}

              <button
                type="button"
                disabled={saving || (!dirty && draft.id !== null)}
                onClick={() => void handleSave()}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors disabled:opacity-45",
                  dirty || draft.id === null
                    ? "bg-ink text-app hover:opacity-90"
                    : "border border-edge bg-card text-ink-secondary",
                )}
              >
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                {draft.id ? "Enregistrer" : "Créer"}
              </button>

              {draft.id && !confirmDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  title="Supprimer ce workflow"
                  className="inline-flex size-8 items-center justify-center rounded-md border border-edge bg-card text-ink-secondary transition-colors hover:border-danger/40 hover:text-danger"
                >
                  <Trash2 size={14} />
                </button>
              )}
              {draft.id && confirmDelete && (
                <div className="flex items-center gap-1.5 rounded-md border border-danger/40 bg-danger/10 px-2 py-1 text-[12px]">
                  <span className="text-danger">Supprimer ?</span>
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    className="rounded bg-danger px-2 py-0.5 text-[11px] font-medium text-white"
                  >
                    Oui
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded px-1.5 py-0.5 text-[11px] text-ink-secondary hover:text-ink"
                  >
                    Non
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Optional run input bar */}
          {runInputOpen && draft.id && (
            <div className="flex flex-col gap-2 rounded-xl border border-accent/30 bg-card p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-ink">
                  Entrée optionnelle pour cette exécution (<code className="text-[11px] text-ink-secondary">{"{{input}}"}</code>)
                </span>
                <button
                  type="button"
                  onClick={() => setRunInputOpen(false)}
                  className="text-[12px] text-ink-secondary hover:text-ink"
                >
                  Fermer
                </button>
              </div>
              <textarea
                rows={2}
                value={runInput}
                onChange={(e) => setRunInput(e.target.value)}
                placeholder="Ex: sujet, lien, consigne spécifique… (laisse vide pour lancer tel quel)"
                className="w-full resize-y rounded-lg border border-edge bg-app px-3 py-2 text-[13px] text-ink outline-none focus:border-accent"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={runningNow}
                  onClick={() => void handleRunNow()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {runningNow ? <Loader2 size={14} className="animate-spin" /> : <Play size={13} />}
                  Démarrer maintenant
                </button>
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[13px] text-danger">
              {error}
            </div>
          )}
          {notice && (
            <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-[13px] text-emerald-500">
              {notice}
            </div>
          )}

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
                      className="w-24 rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink tabular-nums"
                    />
                    minutes
                  </label>
                )}

                {draft.trigger.schedule.type === "cron" && (
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
                      Expression (5 champs)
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

          {/* Steps editor */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap size={15} className="text-ink-secondary" />
                <h2 className="text-[13px] font-semibold text-ink">
                  Étapes ({draft.steps.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={addStep}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-edge bg-card px-2.5 text-[12px] font-medium text-ink hover:bg-ink/[0.06]"
              >
                <Plus size={14} />
                Ajouter une étape
              </button>
            </div>

            <div className="space-y-3">
              {draft.steps.map((step, index) => {
                const condMode: WorkflowStepConditionMode = step.condition?.mode ?? "always";
                const priorSteps = draft.steps.slice(0, index);
                return (
                  <div key={`${step.id}-${index}`} className="rounded-xl border border-edge bg-card p-4">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      <span className="inline-flex size-6 items-center justify-center rounded-full bg-ink/[0.09] text-[11px] font-semibold text-ink tabular-nums">
                        {index + 1}
                      </span>
                      <input
                        type="text"
                        value={step.name}
                        onChange={(e) => updateStep(index, { name: e.target.value })}
                        placeholder="Nom de l'étape"
                        className="min-w-[140px] flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] font-semibold text-ink outline-none focus:border-edge focus:bg-app"
                      />
                      <code
                        title="Identifiant utilisable via {{steps.<id>}}"
                        className="rounded bg-ink/[0.06] px-2 py-0.5 font-mono text-[11px] text-ink-secondary"
                      >
                        {`{{steps.${step.id}}}`}
                      </code>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => moveStep(index, -1)}
                          title="Monter"
                          className="rounded p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink disabled:opacity-30"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          disabled={index === draft.steps.length - 1}
                          onClick={() => moveStep(index, 1)}
                          title="Descendre"
                          className="rounded p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink disabled:opacity-30"
                        >
                          <ArrowDown size={13} />
                        </button>
                        <button
                          type="button"
                          disabled={draft.steps.length <= 1}
                          onClick={() => removeStep(index)}
                          title="Supprimer l'étape"
                          className="rounded p-1 text-ink-secondary hover:bg-danger/10 hover:text-danger disabled:opacity-30"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="mb-2.5 flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
                        Agent
                        <select
                          value={step.botId}
                          onChange={(e) => updateStep(index, { botId: e.target.value })}
                          className="rounded-md border border-edge bg-app px-2.5 py-1 text-[12px] font-medium text-ink"
                        >
                          {visibleBots.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      {index > 0 && (
                        <label className="flex items-center gap-1.5 text-[12px] text-ink-secondary">
                          Condition
                          <select
                            value={condMode}
                            onChange={(e) => {
                              const mode = e.target.value as WorkflowStepConditionMode;
                              updateStep(index, {
                                condition: mode === "always" ? undefined : { mode, value: step.condition?.value ?? "" },
                              });
                            }}
                            className="rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink"
                          >
                            <option value="always">Toujours</option>
                            <option value="if_prev_ok">Si l'étape précédente a réussi</option>
                            <option value="if_contains">Si le résultat précédent contient…</option>
                            <option value="if_not_contains">Si le résultat précédent ne contient pas…</option>
                          </select>
                        </label>
                      )}

                      {(condMode === "if_contains" || condMode === "if_not_contains") && (
                        <input
                          type="text"
                          value={step.condition?.value ?? ""}
                          onChange={(e) => updateStep(index, { condition: { mode: condMode, value: e.target.value } })}
                          placeholder="Mot-clé…"
                          className="w-36 rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink"
                        />
                      )}

                      <label className="flex items-center gap-1.5 text-[12px] text-ink-secondary">
                        Si échec
                        <select
                          value={step.onError ?? "stop"}
                          onChange={(e) => updateStep(index, { onError: e.target.value as WorkflowStepErrorPolicy })}
                          className="rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink"
                        >
                          <option value="stop">Arrêter</option>
                          <option value="continue">Continuer</option>
                        </select>
                      </label>

                      <label className="flex items-center gap-1.5 text-[12px] text-ink-secondary">
                        Max
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={step.timeoutMinutes ?? 10}
                          onChange={(e) => updateStep(index, { timeoutMinutes: Math.max(1, Math.min(60, Number(e.target.value) || 10)) })}
                          className="w-14 rounded-md border border-edge bg-app px-2 py-1 text-[12px] text-ink tabular-nums"
                        />
                        min
                      </label>
                    </div>

                    <textarea
                      rows={3}
                      value={step.prompt}
                      onChange={(e) => updateStep(index, { prompt: e.target.value })}
                      placeholder="Instructions pour cet agent… (ex: Résume {{prev}} et prépare 3 actions concrètes)"
                      className="w-full resize-y rounded-lg border border-edge bg-app px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-secondary/50 focus:border-accent"
                    />

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-ink-secondary">Insérer :</span>
                      <button
                        type="button"
                        onClick={() => insertToken(index, "{{input}}")}
                        className="rounded bg-ink/[0.06] px-2 py-0.5 font-mono text-[11px] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink"
                      >
                        {"{{input}}"}
                      </button>
                      {index > 0 && (
                        <button
                          type="button"
                          onClick={() => insertToken(index, "{{prev}}")}
                          className="rounded bg-ink/[0.06] px-2 py-0.5 font-mono text-[11px] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink"
                        >
                          {"{{prev}}"}
                        </button>
                      )}
                      {priorSteps.map((ps) => (
                        <button
                          key={ps.id}
                          type="button"
                          onClick={() => insertToken(index, `{{steps.${ps.id}}}`)}
                          className="rounded bg-ink/[0.06] px-2 py-0.5 font-mono text-[11px] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink"
                        >
                          {`{{steps.${ps.id}}}`}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Run history */}
          <section className="space-y-2.5 pb-6">
            <h2 className="text-[13px] font-semibold text-ink">
              Historique des exécutions ({workflowRuns.length})
            </h2>
            {workflowRuns.length === 0 ? (
              <div className="rounded-xl border border-dashed border-edge p-4 text-[13px] text-ink-secondary">
                Aucune exécution enregistrée pour le moment.
              </div>
            ) : (
              <div className="space-y-2">
                {workflowRuns.map((run) => {
                  const pill = statusPill(run.status);
                  const expanded = Boolean(expandedRuns[run.id]);
                  const duration = formatDuration(run.startedAt, run.finishedAt);
                  return (
                    <div key={run.id} className="rounded-xl border border-edge bg-card">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setExpandedRuns((prev) => ({ ...prev, [run.id]: !prev[run.id] }))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setExpandedRuns((prev) => ({ ...prev, [run.id]: !prev[run.id] }));
                          }
                        }}
                        className="flex cursor-pointer items-center gap-2.5 px-3.5 py-2.5"
                      >
                        {expanded ? <ChevronDown size={14} className="text-ink-secondary" /> : <ChevronRight size={14} className="text-ink-secondary" />}
                        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", pill.cls)}>
                          {pill.label}
                        </span>
                        <span className="text-[12px] font-medium text-ink">
                          {run.triggerSource === "manual" ? "Manuel" : run.triggerSource === "schedule" ? "Planifié" : "Bot"}
                        </span>
                        <span className="text-[12px] text-ink-secondary">{formatDateTime(run.createdAt)}</span>
                        {duration && <span className="text-[11px] text-ink-secondary tabular-nums">({duration})</span>}
                        {run.error && <span className="min-w-0 flex-1 truncate text-[12px] text-danger">{run.error}</span>}
                        {run.status === "running" && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCancelRun(run.id);
                            }}
                            className="ms-auto inline-flex items-center gap-1 rounded-md border border-danger/30 bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger hover:bg-danger/20"
                          >
                            <Square size={10} />
                            Arrêter
                          </button>
                        )}
                      </div>

                      {expanded && (
                        <div className="space-y-2 border-t border-edge px-4 py-3">
                          {run.input && (
                            <div className="rounded-lg bg-app px-3 py-2 text-[12px] text-ink-secondary">
                              <span className="font-medium text-ink">Entrée : </span>
                              {run.input}
                            </div>
                          )}
                          {run.steps.map((s, idx) => {
                            const sp = statusPill(s.status);
                            const stepBot = botNameById.get(s.botId);
                            return (
                              <div key={`${s.stepId}-${idx}`} className="rounded-lg border border-edge bg-app p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[11px] font-semibold text-ink-secondary tabular-nums">#{idx + 1}</span>
                                  <span className="text-[12px] font-medium text-ink">{s.stepName}</span>
                                  <span className="text-[11px] text-ink-secondary">· {s.botName ?? stepBot?.name ?? s.botId}</span>
                                  <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-medium", sp.cls)}>{sp.label}</span>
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
                                {s.error && <p className="mt-1.5 text-[12px] text-danger">{s.error}</p>}
                                {s.output && (
                                  <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-card p-2.5 font-sans text-[12px] text-ink">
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
          </section>
        </div>
      </main>
    </div>
  );
}
