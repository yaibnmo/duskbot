import { useMemo } from "react";

import {
  Clock,
  Copy,
  Link2,
  Link2Off,
  Trash2,
  X,
  Zap,
} from "@/icons";
import { cn } from "@/lib/cn";
import type { Bot } from "@/state/store";
import {
  getStepKind,
  type WorkflowConditionBranch,
  type WorkflowHttpMethod,
  type WorkflowSchedule,
  type WorkflowStep,
  type WorkflowStepConditionMode,
  type WorkflowStepErrorPolicy,
  type WorkflowTrigger,
} from "../../../shared/workflows";
import { WORKFLOW_BLOCK_BY_KIND } from "./workflowBlocks";
import { TRIGGER_NODE_ID } from "./WorkflowCanvas";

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

interface WorkflowInspectorProps {
  selectedNodeId: string | null;
  trigger: WorkflowTrigger;
  nextRunLabel?: string;
  steps: WorkflowStep[];
  visibleBots: Bot[];
  onClose: () => void;
  onChangeTrigger: (trigger: WorkflowTrigger) => void;
  onUpdateStep: (stepId: string, patch: Partial<WorkflowStep>) => void;
  onDuplicateStep: (stepId: string) => void;
  onDeleteStep: (stepId: string) => void;
  onDisconnect: (fromId: string, toId: string) => void;
}

function headersToText(headers?: Record<string, string>): string {
  if (!headers) return "";
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function textToHeaders(text: string): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function WorkflowInspector({
  selectedNodeId,
  trigger,
  nextRunLabel,
  steps,
  visibleBots,
  onClose,
  onChangeTrigger,
  onUpdateStep,
  onDuplicateStep,
  onDeleteStep,
  onDisconnect,
}: WorkflowInspectorProps) {
  const step = useMemo(
    () => (selectedNodeId && selectedNodeId !== TRIGGER_NODE_ID ? steps.find((s) => s.id === selectedNodeId) ?? null : null),
    [selectedNodeId, steps],
  );

  const stepById = useMemo(() => {
    const map = new Map<string, WorkflowStep>();
    for (const s of steps) map.set(s.id, s);
    return map;
  }, [steps]);

  if (!selectedNodeId) return null;

  // Trigger Inspector
  if (selectedNodeId === TRIGGER_NODE_ID) {
    const setTriggerMode = (mode: "manual" | "schedule") => {
      onChangeTrigger(
        mode === "manual"
          ? { type: "manual" }
          : {
              type: "schedule",
              schedule: { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5], timeZone: LOCAL_TZ },
            },
      );
    };

    const setScheduleKind = (kind: WorkflowSchedule["type"]) => {
      if (kind === "daily") {
        onChangeTrigger({ type: "schedule", schedule: { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5], timeZone: LOCAL_TZ } });
      } else if (kind === "interval") {
        onChangeTrigger({ type: "schedule", schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() } });
      } else {
        onChangeTrigger({ type: "schedule", schedule: { type: "cron", expression: "0 9 * * 1-5", timeZone: LOCAL_TZ } });
      }
    };

    return (
      <aside className="flex w-[332px] shrink-0 flex-col border-l border-edge bg-card">
        <div className="flex items-center justify-between gap-2 border-b border-edge px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-6 items-center justify-center rounded-lg bg-accent/15 text-accent">
              {trigger.type === "schedule" ? <Clock size={13} /> : <Zap size={13} />}
            </span>
            <h2 className="text-[13px] font-semibold text-ink">Déclencheur</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium uppercase tracking-wide text-ink-secondary">Mode</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setTriggerMode("manual")}
                className={cn(
                  "rounded-lg border px-2.5 py-2 text-[12px] font-medium transition-colors",
                  trigger.type === "manual"
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-edge bg-app text-ink-secondary hover:text-ink",
                )}
              >
                Manuel / Bot
              </button>
              <button
                type="button"
                onClick={() => setTriggerMode("schedule")}
                className={cn(
                  "rounded-lg border px-2.5 py-2 text-[12px] font-medium transition-colors",
                  trigger.type === "schedule"
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-edge bg-app text-ink-secondary hover:text-ink",
                )}
              >
                Planifié
              </button>
            </div>
          </div>

          {trigger.type === "schedule" && (
            <div className="space-y-3 border-t border-edge pt-3">
              <div className="flex items-center gap-1">
                {(["daily", "interval", "cron"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setScheduleKind(kind)}
                    className={cn(
                      "flex-1 rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors",
                      trigger.schedule.type === kind
                        ? "bg-ink/[0.12] text-ink"
                        : "text-ink-secondary hover:bg-ink/[0.06] hover:text-ink",
                    )}
                  >
                    {kind === "daily" ? "Quotidien" : kind === "interval" ? "Intervalle" : "Cron"}
                  </button>
                ))}
              </div>

              {trigger.schedule.type === "daily" && (
                <div className="space-y-3">
                  <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
                    Heure
                    <input
                      type="time"
                      value={trigger.schedule.time}
                      onChange={(e) => {
                        if (trigger.schedule.type !== "daily") return;
                        onChangeTrigger({ type: "schedule", schedule: { ...trigger.schedule, time: e.target.value } });
                      }}
                      className="rounded-md border border-edge bg-app px-2.5 py-1.5 text-[12px] text-ink"
                    />
                  </label>
                  <div className="space-y-1.5">
                    <span className="text-[12px] text-ink-secondary">Jours</span>
                    <div className="flex flex-wrap gap-1">
                      {WEEKDAY_LABELS.map(({ day, short }) => {
                        const checked = trigger.schedule.type === "daily" && trigger.schedule.weekdays.includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            onClick={() => {
                              if (trigger.schedule.type !== "daily") return;
                              const cur = trigger.schedule.weekdays;
                              const next = cur.includes(day) ? cur.filter((x) => x !== day) : [...cur, day].sort((a, b) => a - b);
                              if (next.length === 0) return;
                              onChangeTrigger({ type: "schedule", schedule: { ...trigger.schedule, weekdays: next } });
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
                </div>
              )}

              {trigger.schedule.type === "interval" && (
                <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
                  Toutes les (minutes)
                  <input
                    type="number"
                    min={5}
                    max={43200}
                    value={trigger.schedule.everyMinutes}
                    onChange={(e) => {
                      if (trigger.schedule.type !== "interval") return;
                      onChangeTrigger({
                        type: "schedule",
                        schedule: { ...trigger.schedule, everyMinutes: Math.max(5, Number(e.target.value) || 5) },
                      });
                    }}
                    className="rounded-md border border-edge bg-app px-2.5 py-1.5 text-[12px] tabular-nums text-ink"
                  />
                </label>
              )}

              {trigger.schedule.type === "cron" && (
                <div className="space-y-2.5">
                  <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
                    Expression Cron (5 champs)
                    <input
                      type="text"
                      value={trigger.schedule.expression}
                      onChange={(e) => {
                        if (trigger.schedule.type !== "cron") return;
                        onChangeTrigger({ type: "schedule", schedule: { ...trigger.schedule, expression: e.target.value } });
                      }}
                      placeholder="0 9 * * 1-5"
                      className="rounded-md border border-edge bg-app px-2.5 py-1.5 font-mono text-[12px] text-ink"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
                    Fuseau IANA
                    <input
                      type="text"
                      value={trigger.schedule.timeZone}
                      onChange={(e) => {
                        if (trigger.schedule.type !== "cron") return;
                        onChangeTrigger({ type: "schedule", schedule: { ...trigger.schedule, timeZone: e.target.value } });
                      }}
                      placeholder="Europe/Paris"
                      className="rounded-md border border-edge bg-app px-2.5 py-1.5 text-[12px] text-ink"
                    />
                  </label>
                </div>
              )}

              {nextRunLabel && (
                <div className="rounded-lg bg-app px-3 py-2 text-[11.5px] text-ink-secondary">
                  Prochain lancement : <span className="font-medium text-ink">{nextRunLabel}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    );
  }

  if (!step) return null;

  const kind = getStepKind(step);
  const meta = WORKFLOW_BLOCK_BY_KIND[kind];
  const Icon = meta.icon;

  const otherSteps = steps.filter((s) => s.id !== step.id);
  const incomingIds = step.dependsOn ?? [];
  const outgoingSteps = steps.filter((s) => s.dependsOn?.includes(step.id));

  const appendToken = (field: "prompt" | "httpUrl" | "httpBody" | "command", token: string) => {
    const cur = step[field] ?? "";
    const sep = cur && !cur.endsWith(" ") && !cur.endsWith("\n") && field !== "httpUrl" ? " " : "";
    onUpdateStep(step.id, { [field]: `${cur}${sep}${token}` });
  };

  const renderVarChips = (field: "prompt" | "httpUrl" | "httpBody" | "command") => (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      <button
        type="button"
        onClick={() => appendToken(field, "{{input}}")}
        className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink"
      >
        {"{{input}}"}
      </button>
      <button
        type="button"
        onClick={() => appendToken(field, "{{prev}}")}
        className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink"
      >
        {"{{prev}}"}
      </button>
      {otherSteps.slice(0, 6).map((os) => (
        <button
          key={os.id}
          type="button"
          onClick={() => appendToken(field, `{{steps.${os.id}}}`)}
          className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink"
        >
          {`{{steps.${os.id}}}`}
        </button>
      ))}
    </div>
  );

  return (
    <aside className="flex w-[348px] shrink-0 flex-col border-l border-edge bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-edge px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-lg", meta.badgeCls)}>
            <Icon size={13} />
          </span>
          <span className="truncate text-[13px] font-semibold text-ink">{meta.label}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Dupliquer ce bloc"
            onClick={() => onDuplicateStep(step.id)}
            className="rounded-md p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            disabled={steps.length <= 1}
            title="Supprimer ce bloc"
            onClick={() => onDeleteStep(step.id)}
            className="rounded-md p-1 text-ink-secondary hover:bg-danger/10 hover:text-danger disabled:opacity-30"
          >
            <Trash2 size={13} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Name & ID */}
        <div className="space-y-1.5">
          <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
            Nom du bloc
            <input
              type="text"
              value={step.name}
              onChange={(e) => onUpdateStep(step.id, { name: e.target.value })}
              className="rounded-lg border border-edge bg-app px-2.5 py-1.5 text-[13px] font-medium text-ink outline-none focus:border-accent"
            />
          </label>
          <div className="flex items-center justify-between text-[11px] text-ink-secondary">
            <span>Variable de sortie :</span>
            <code className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-ink">
              {`{{steps.${step.id}}}`}
            </code>
          </div>
        </div>

        {/* Kind-specific fields */}
        {kind === "agent" && (
          <div className="space-y-3 border-t border-edge pt-3">
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              Agent
              <select
                value={step.botId ?? ""}
                onChange={(e) => onUpdateStep(step.id, { botId: e.target.value })}
                className="rounded-lg border border-edge bg-app px-2.5 py-1.5 text-[12.5px] font-medium text-ink outline-none focus:border-accent"
              >
                {visibleBots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>

            <div>
              <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
                Instructions
                <textarea
                  rows={5}
                  value={step.prompt ?? ""}
                  onChange={(e) => onUpdateStep(step.id, { prompt: e.target.value })}
                  placeholder="Ex : Résume {{prev}} et propose 3 actions…"
                  className="w-full resize-y rounded-lg border border-edge bg-app px-2.5 py-2 text-[12.5px] text-ink outline-none placeholder:text-ink-secondary/50 focus:border-accent"
                />
              </label>
              {renderVarChips("prompt")}
            </div>
          </div>
        )}

        {kind === "condition" && (
          <div className="space-y-3 border-t border-edge pt-3">
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              Règle à tester sur la sortie précédente
              <select
                value={step.condition?.mode ?? "if_contains"}
                onChange={(e) => {
                  const mode = e.target.value as WorkflowStepConditionMode;
                  onUpdateStep(step.id, { condition: { mode, value: step.condition?.value ?? "" } });
                }}
                className="rounded-lg border border-edge bg-app px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
              >
                <option value="if_contains">Contient le texte…</option>
                <option value="if_not_contains">Ne contient pas le texte…</option>
                <option value="equals">Est exactement égal à…</option>
                <option value="regex">Correspond à l'expression (regex)…</option>
                <option value="if_prev_ok">L'étape précédente a réussi</option>
                <option value="always">Toujours vrai</option>
              </select>
            </label>

            {["if_contains", "if_not_contains", "equals", "regex"].includes(step.condition?.mode ?? "if_contains") && (
              <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
                Valeur attendue
                <input
                  type="text"
                  value={step.condition?.value ?? ""}
                  onChange={(e) =>
                    onUpdateStep(step.id, {
                      condition: { mode: step.condition?.mode ?? "if_contains", value: e.target.value },
                    })
                  }
                  placeholder="Ex : URGENT, OK, ^[0-9]+…"
                  className="rounded-lg border border-edge bg-app px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                />
              </label>
            )}

            <div className="rounded-lg bg-app p-2.5 text-[11.5px] text-ink-secondary">
              Relie la sortie <span className="font-semibold text-emerald-500">Oui</span> aux blocs à exécuter si la condition est vraie, et <span className="font-semibold text-amber-500">Non</span> sinon.
            </div>
          </div>
        )}

        {kind === "transform" && (
          <div className="space-y-2 border-t border-edge pt-3">
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              Modèle de sortie (sans appel IA)
              <textarea
                rows={5}
                value={step.prompt ?? ""}
                onChange={(e) => onUpdateStep(step.id, { prompt: e.target.value })}
                placeholder="Ex : Synthèse :&#10;{{steps.etape-1}}&#10;---&#10;{{steps.etape-2}}"
                className="w-full resize-y rounded-lg border border-edge bg-app px-2.5 py-2 text-[12.5px] text-ink outline-none placeholder:text-ink-secondary/50 focus:border-accent"
              />
            </label>
            {renderVarChips("prompt")}
          </div>
        )}

        {kind === "delay" && (
          <div className="space-y-2.5 border-t border-edge pt-3">
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              Durée d'attente (secondes)
              <input
                type="number"
                min={1}
                max={3600}
                value={step.delaySeconds ?? 10}
                onChange={(e) =>
                  onUpdateStep(step.id, {
                    delaySeconds: Math.max(1, Math.min(3600, Number(e.target.value) || 1)),
                  })
                }
                className="rounded-lg border border-edge bg-app px-2.5 py-1.5 text-[12.5px] tabular-nums text-ink outline-none focus:border-accent"
              />
            </label>
            <div className="flex flex-wrap gap-1">
              {[
                { label: "10s", sec: 10 },
                { label: "30s", sec: 30 },
                { label: "1 min", sec: 60 },
                { label: "5 min", sec: 300 },
                { label: "15 min", sec: 900 },
              ].map((preset) => (
                <button
                  key={preset.sec}
                  type="button"
                  onClick={() => onUpdateStep(step.id, { delaySeconds: preset.sec })}
                  className={cn(
                    "rounded-md px-2 py-1 text-[11px] font-medium",
                    (step.delaySeconds ?? 10) === preset.sec
                      ? "bg-accent text-white"
                      : "bg-app text-ink-secondary hover:text-ink",
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {kind === "http" && (
          <div className="space-y-3 border-t border-edge pt-3">
            <div className="flex gap-2">
              <label className="flex w-24 flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
                Méthode
                <select
                  value={step.httpMethod ?? "GET"}
                  onChange={(e) => onUpdateStep(step.id, { httpMethod: e.target.value as WorkflowHttpMethod })}
                  className="rounded-lg border border-edge bg-app px-2 py-1.5 text-[12px] font-medium text-ink"
                >
                  {(["GET", "POST", "PUT", "PATCH", "DELETE"] as const).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
                URL
                <input
                  type="text"
                  value={step.httpUrl ?? ""}
                  onChange={(e) => onUpdateStep(step.id, { httpUrl: e.target.value })}
                  placeholder="https://api.exemple.com/..."
                  className="rounded-lg border border-edge bg-app px-2.5 py-1.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              En-têtes (un par ligne : Clé: Valeur)
              <textarea
                rows={2}
                value={headersToText(step.httpHeaders)}
                onChange={(e) => onUpdateStep(step.id, { httpHeaders: textToHeaders(e.target.value) })}
                placeholder="Content-Type: application/json"
                className="w-full resize-y rounded-lg border border-edge bg-app px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none focus:border-accent"
              />
            </label>

            {(step.httpMethod ?? "GET") !== "GET" && (
              <div>
                <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
                  Corps de la requête
                  <textarea
                    rows={3}
                    value={step.httpBody ?? ""}
                    onChange={(e) => onUpdateStep(step.id, { httpBody: e.target.value })}
                    placeholder='{"text": "{{prev}}"}'
                    className="w-full resize-y rounded-lg border border-edge bg-app px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none focus:border-accent"
                  />
                </label>
                {renderVarChips("httpBody")}
              </div>
            )}
          </div>
        )}

        {kind === "shell" && (
          <div className="space-y-3 border-t border-edge pt-3">
            <div>
              <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
                Commande shell
                <textarea
                  rows={3}
                  value={step.command ?? ""}
                  onChange={(e) => onUpdateStep(step.id, { command: e.target.value })}
                  placeholder="Ex : git status -sb"
                  className="w-full resize-y rounded-lg border border-edge bg-app px-2.5 py-2 font-mono text-[12px] text-ink outline-none focus:border-accent"
                />
              </label>
              {renderVarChips("command")}
            </div>
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              Dossier d'exécution (optionnel)
              <input
                type="text"
                value={step.cwd ?? ""}
                onChange={(e) => onUpdateStep(step.id, { cwd: e.target.value || undefined })}
                placeholder="~/Projects/..."
                className="rounded-lg border border-edge bg-app px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none focus:border-accent"
              />
            </label>
          </div>
        )}

        {/* Error policy & Timeout (for blocks that can fail / take time) */}
        {(kind === "agent" || kind === "http" || kind === "shell") && (
          <div className="grid grid-cols-2 gap-2.5 border-t border-edge pt-3">
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              En cas d'échec
              <select
                value={step.onError ?? "stop"}
                onChange={(e) => onUpdateStep(step.id, { onError: e.target.value as WorkflowStepErrorPolicy })}
                className="rounded-lg border border-edge bg-app px-2 py-1.5 text-[12px] text-ink"
              >
                <option value="stop">Arrêter le workflow</option>
                <option value="continue">Continuer</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink-secondary">
              Délai max (min)
              <input
                type="number"
                min={1}
                max={60}
                value={step.timeoutMinutes ?? 10}
                onChange={(e) =>
                  onUpdateStep(step.id, {
                    timeoutMinutes: Math.max(1, Math.min(60, Number(e.target.value) || 10)),
                  })
                }
                className="rounded-lg border border-edge bg-app px-2.5 py-1.5 text-[12px] tabular-nums text-ink"
              />
            </label>
          </div>
        )}

        {/* Connections overview */}
        <div className="space-y-2 border-t border-edge pt-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink-secondary">
            <Link2 size={12} />
            <span>Liaisons</span>
          </div>

          {incomingIds.length === 0 ? (
            <div className="rounded-lg bg-app px-2.5 py-1.5 text-[11.5px] text-ink-secondary">
              Entrée : <span className="font-medium text-ink">Déclencheur</span>
            </div>
          ) : (
            <div className="space-y-1">
              {incomingIds.map((depId) => {
                const parent = stepById.get(depId);
                const branch: WorkflowConditionBranch | undefined = step.dependsOnBranches?.[depId];
                return (
                  <div key={depId} className="flex items-center justify-between gap-2 rounded-lg bg-app px-2.5 py-1.5 text-[11.5px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-ink-secondary">De</span>
                      <span className="truncate font-medium text-ink">{parent?.name ?? depId}</span>
                      {branch && (
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white",
                            branch === "true" ? "bg-emerald-500" : "bg-amber-500",
                          )}
                        >
                          {branch === "true" ? "Oui" : "Non"}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      title="Supprimer cette liaison"
                      onClick={() => onDisconnect(depId, step.id)}
                      className="rounded p-0.5 text-ink-secondary hover:bg-danger/10 hover:text-danger"
                    >
                      <Link2Off size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {outgoingSteps.length > 0 && (
            <div className="space-y-1">
              {outgoingSteps.map((child) => {
                const branch = child.dependsOnBranches?.[step.id];
                return (
                  <div key={child.id} className="flex items-center justify-between gap-2 rounded-lg bg-app px-2.5 py-1.5 text-[11.5px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-ink-secondary">Vers</span>
                      <span className="truncate font-medium text-ink">{child.name}</span>
                      {branch && (
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white",
                            branch === "true" ? "bg-emerald-500" : "bg-amber-500",
                          )}
                        >
                          {branch === "true" ? "Oui" : "Non"}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      title="Supprimer cette liaison"
                      onClick={() => onDisconnect(step.id, child.id)}
                      className="rounded p-0.5 text-ink-secondary hover:bg-danger/10 hover:text-danger"
                    >
                      <Link2Off size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
