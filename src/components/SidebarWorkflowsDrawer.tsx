import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";

import { ChevronDown, ChevronUp, GitBranch, Loader2, Plus } from "@/icons";
import { cn } from "@/lib/cn";
import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { api, useStore } from "@/state/store";
import type { Workflow, WorkflowRun, WorkflowTrigger } from "../../shared/workflows";
import { MENU_SHEET } from "./menu-recipe";
import { SIMPLE_TOP_BUTTON } from "./SidebarSimpleTop";

function formatTriggerShort(trigger: WorkflowTrigger): string {
  if (trigger.type === "manual") return "Manuel";
  const s = trigger.schedule;
  if (s.type === "daily") {
    const days = s.weekdays.length === 7
      ? "Tous les jours"
      : s.weekdays.length === 5 && !s.weekdays.includes(0) && !s.weekdays.includes(6)
        ? "Lun–Ven"
        : `${s.weekdays.length} j/sem`;
    return `${days} à ${s.time}`;
  }
  if (s.type === "interval") {
    if (s.everyMinutes % 60 === 0 && s.everyMinutes >= 60) {
      return `Toutes les ${s.everyMinutes / 60} h`;
    }
    return `Toutes les ${s.everyMinutes} min`;
  }
  return `Cron · ${s.expression}`;
}

function useWorkflowsLoader(active: boolean) {
  const { state, dispatch } = useStore();
  const [loading, setLoading] = useState(false);
  const loadedOnce = useRef(false);

  const load = useCallback(async () => {
    if (loadedOnce.current) return;
    loadedOnce.current = true;
    setLoading(true);
    try {
      const data = await api<{ workflows: Workflow[]; runs: WorkflowRun[] }>("/api/workflows", { background: true });
      if (data && Array.isArray(data.workflows)) {
        dispatch({ type: "workflowsHydrated", workflows: data.workflows, runs: data.runs ?? [] });
      }
    } catch {
      loadedOnce.current = false;
    } finally {
      setLoading(false);
    }
  }, [dispatch]);

  useEffect(() => {
    if (!active) return;
    if (state.workflows.length > 0) {
      loadedOnce.current = true;
      return;
    }
    void load();
  }, [active, state.workflows.length, load]);

  return loading;
}

function WorkflowRows({
  loading,
  onSelect,
  onNew,
}: {
  loading: boolean;
  onSelect: (w: Workflow) => void;
  onNew: () => void;
}) {
  const { state, dispatch } = useStore();

  const toggleEnabled = async (w: Workflow) => {
    try {
      const res = await api<{ workflow: Workflow }>(`/api/workflows/${w.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !w.enabled }),
      });
      if (res?.workflow) dispatch({ type: "workflowPatched", workflow: res.workflow });
    } catch {
      /* ignore quick-toggle failure; editor shows full errors */
    }
  };

  if (loading && state.workflows.length === 0) {
    return (
      <div className="flex items-center justify-center py-6 text-[12.5px] text-ink-secondary">
        <Loader2 size={14} className="mr-2 animate-spin" />
        Chargement…
      </div>
    );
  }

  if (state.workflows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-3 py-6 text-center">
        <p className="text-[12.5px] font-medium text-ink">Aucun workflow</p>
        <p className="text-[11.5px] leading-4 text-ink-secondary">
          Assemble des blocs visuellement et relie tes bots.
        </p>
        <button
          type="button"
          onClick={onNew}
          className="mt-1 inline-flex h-7 items-center gap-1 rounded-full bg-ink/[0.08] px-3 text-[12px] font-medium text-ink transition-colors hover:bg-ink/[0.14]"
        >
          <Plus size={12} />
          Nouveau workflow
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {state.workflows.map((w) => {
        const active = state.activeView === "workflows" && state.selectedWorkflowId === w.id;
        const isRunning = state.workflowRuns.some((r) => r.workflowId === w.id && r.status === "running");
        return (
          <div
            key={w.id}
            role="button"
            tabIndex={0}
            data-sidebar-workflow-row={w.id}
            onClick={() => onSelect(w)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(w);
              }
            }}
            className={cn(
              "group flex cursor-pointer flex-col gap-0.5 rounded-[10px] px-2.5 py-2 transition-colors",
              active ? "bg-ink/[0.09] text-ink" : "text-ink hover:bg-ink/[0.05]",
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
                  void toggleEnabled(w);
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
              <span className="truncate">{formatTriggerShort(w.trigger)}</span>
              <span className="shrink-0 tabular-nums">
                {w.steps.length} bloc{w.steps.length > 1 ? "s" : ""}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Single-sidebar Workflows drawer: sits cleanly above the quotas card with no card chrome when closed,
 * and rises up to roughly half the sidebar height when opened to reveal the workflows list and "+ Nouveau".
 */
export function SidebarWorkflowsDrawer() {
  const { state, dispatch } = useStore();
  const [open, setOpen] = useState(state.activeView === "workflows");
  const loading = useWorkflowsLoader(open);
  const running = state.workflowRuns.some((r) => r.status === "running");

  useEffect(() => {
    if (state.activeView === "workflows") setOpen(true);
  }, [state.activeView]);

  const toggle = () => {
    if (!open) {
      setOpen(true);
      if (state.activeView !== "workflows") {
        if (state.selectedWorkflowId) {
          dispatch({ type: "selectWorkflow", workflowId: state.selectedWorkflowId });
        } else if (state.workflows.length > 0) {
          dispatch({ type: "selectWorkflow", workflowId: state.workflows[0].id });
        } else {
          dispatch({ type: "showWorkflows" });
        }
      }
    } else {
      setOpen(false);
    }
  };

  return (
    <div
      data-sidebar-workflows-drawer={open ? "open" : "closed"}
      className={cn(
        "shrink-0 transition-colors",
        open && "border-t border-hairline/70",
      )}
    >
      <div className="flex items-center gap-1 px-3 py-1.5">
        <button
          type="button"
          data-sidebar-workflows-toggle=""
          aria-expanded={open}
          onClick={toggle}
          className={cn(
            "group flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-ink/[0.04]",
            open || state.activeView === "workflows" ? "text-ink" : "text-ink-secondary hover:text-ink",
          )}
        >
          <GitBranch size={15} className="shrink-0 opacity-80 group-hover:opacity-100" />
          <span className="truncate text-[13px] font-medium leading-none">Workflows</span>
          {running ? (
            <span className="size-1.5 shrink-0 rounded-full bg-accent animate-pulse" />
          ) : state.workflows.length > 0 ? (
            <span className="text-[11px] tabular-nums text-ink-tertiary">{state.workflows.length}</span>
          ) : null}
          <span className="ms-auto text-ink-tertiary transition-colors group-hover:text-ink">
            {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </span>
        </button>

        {open && (
          <button
            type="button"
            data-sidebar-workflows-new=""
            onClick={() => dispatch({ type: "newWorkflow" })}
            title="Nouveau workflow"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-ink/[0.08] px-2 text-[11.5px] font-medium text-ink transition-colors hover:bg-ink/[0.14]"
          >
            <Plus size={12} />
            Nouveau
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="workflows-drawer-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "min(44vh, 380px)", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="h-full overflow-y-auto px-2.5 pb-2 pt-0.5">
              <WorkflowRows
                loading={loading}
                onSelect={(w) => dispatch({ type: "selectWorkflow", workflowId: w.id })}
                onNew={() => dispatch({ type: "newWorkflow" })}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * Compact Workflows icon button for the collapsed sidebar rail, opening a popover with the list and "+ Nouveau".
 */
export function SidebarWorkflowsRailButton() {
  const { state, dispatch } = useStore();
  const [open, setOpen] = useState(false);
  const loading = useWorkflowsLoader(open);
  const wrapRef = useRef<HTMLDivElement>(null);
  usePopoverDismiss(open, wrapRef, () => setOpen(false));

  const running = state.workflowRuns.some((r) => r.status === "running");
  const active = state.activeView === "workflows";

  return (
    <div ref={wrapRef} className="relative flex">
      <button
        type="button"
        data-sidebar-rail-workflows=""
        aria-label="Workflows"
        aria-expanded={open}
        title="Workflows"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          SIMPLE_TOP_BUTTON,
          "relative",
          active && "border-ink/20 bg-ink/[0.1] text-ink",
        )}
      >
        <GitBranch size={16} />
        {running && <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-accent animate-pulse" />}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Workflows"
          className={cn(
            "absolute bottom-0 left-full z-40 ml-3 flex max-h-[min(60vh,420px)] w-[256px] flex-col overflow-hidden",
            MENU_SHEET,
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-hairline/70 px-3 py-2">
            <div className="flex items-center gap-1.5">
              <GitBranch size={14} className="text-ink-secondary" />
              <span className="text-[13px] font-semibold text-ink">Workflows</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                dispatch({ type: "newWorkflow" });
              }}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-ink/[0.08] px-2 text-[11.5px] font-medium text-ink transition-colors hover:bg-ink/[0.14]"
            >
              <Plus size={12} />
              Nouveau
            </button>
          </div>
          <div className="overflow-y-auto p-1.5">
            <WorkflowRows
              loading={loading}
              onSelect={(w) => {
                setOpen(false);
                dispatch({ type: "selectWorkflow", workflowId: w.id });
              }}
              onNew={() => {
                setOpen(false);
                dispatch({ type: "newWorkflow" });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
