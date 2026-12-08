import type { Workflow, WorkflowRun } from "../../shared/workflows.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const WORKFLOW_TOOL = "workflow";
export const WORKFLOW_TOOL_NAMES: ReadonlySet<string> = new Set([WORKFLOW_TOOL]);

export const WORKFLOW_TOOL_DEFINITION = {
  name: WORKFLOW_TOOL,
  description:
    "Create, inspect, update, delete, run or cancel multi-agent workflows. A workflow chains one or more steps assigned to bots in this workspace, passing {{input}}, {{prev}} and {{steps.<stepId>}} between steps, with optional conditions and schedules. Guardrails prevent self-loops, excessive recursion depth and overlapping runs.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: {
        type: "string",
        enum: ["list", "get", "create", "update", "delete", "run", "runs", "cancel"],
        description: "list: all workflows; get: one workflow and its recent runs; create/update/delete: manage a workflow; run: start a workflow; runs: list or inspect runs; cancel: stop a running execution.",
      },
      workflow_id: { type: "string", description: "Workflow ID (required for get, update, delete, run; optional filter for runs)." },
      run_id: { type: "string", description: "Run ID (required for cancel; optional for runs to inspect step outputs)." },
      name: { type: "string", maxLength: 120, description: "Workflow display name (for create/update)." },
      description: { type: "string", maxLength: 500, description: "Short workflow description." },
      enabled: { type: "boolean", description: "Whether the workflow (and its schedule, if any) is enabled." },
      input: { type: "string", maxLength: 8000, description: "Optional input text passed as {{input}} for action=run." },
      max_concurrent_runs: { type: "integer", minimum: 1, maximum: 5, description: "Max overlapping runs (default 1)." },
      trigger: {
        type: "object",
        description: 'Either {"type":"manual"} or {"type":"schedule","schedule":{"type":"daily","time":"09:00","weekdays":[1,2,3,4,5]} | {"type":"interval","everyMinutes":60,"anchorAt":...} | {"type":"cron","expression":"0 9 * * 1-5","timeZone":"Europe/Paris"}}.',
        additionalProperties: true,
      },
      steps: {
        type: "array",
        description: "List of workflow blocks (1 to 20). Each block has name, optional id, optional kind ('agent' default | 'condition' | 'transform' | 'delay' | 'http' | 'shell'), depends_on (upstream block IDs), depends_on_branches ({[conditionStepId]: 'true'|'false'}), on_error ('stop'|'continue'), timeout_minutes (1..60), position ({x, y}). For 'agent': bot_id + prompt. For 'condition': condition ({mode: always|if_prev_ok|if_contains|if_not_contains|equals|regex, value?}). For 'transform': prompt template. For 'delay': delay_seconds (1..3600). For 'http': http_method + http_url + optional http_headers/http_body. For 'shell': command + optional cwd.",
        items: {
          type: "object",
          additionalProperties: true,
        },
      },
    },
    required: ["action"],
  },
} as const;

function formatTrigger(w: Workflow): string {
  if (w.trigger.type === "manual") return "manual";
  const s = w.trigger.schedule;
  if (s.type === "daily") return `daily at ${s.time} (${s.weekdays.join(",")})`;
  if (s.type === "interval") return `every ${s.everyMinutes}m`;
  return `cron "${s.expression}" (${s.timeZone})`;
}

function formatWorkflowSummary(w: Workflow): string {
  const state = w.enabled ? "enabled" : "paused";
  const next = w.nextRunAt ? `, next ${new Date(w.nextRunAt).toISOString()}` : "";
  return `- ${w.name} [id: ${w.id}] (${state}, ${formatTrigger(w)}, ${w.steps.length} step${w.steps.length > 1 ? "s" : ""}${next})`;
}

function formatRunSummary(r: WorkflowRun, detailed = false): string {
  const header = `Run ${r.id} · ${r.workflowName} · status=${r.status} · source=${r.triggerSource}${r.error ? ` · error=${r.error}` : ""}`;
  if (!detailed) return `- ${header}`;
  const lines = [header];
  for (const s of r.steps) {
    const out = s.output ? `\n    output: ${s.output.slice(0, 600)}` : "";
    const err = s.error ? ` (error: ${s.error})` : "";
    lines.push(`  - [${s.status}] ${s.stepName} (${s.stepId}, bot=${s.botName ?? s.botId})${err}${out}`);
  }
  return lines.join("\n");
}

export async function callWorkflowTool(_name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
  if (!action) return { isError: true, text: "action is required (list, get, create, update, delete, run, runs, cancel)." };

  const res = await context.client.apiResponse("/api/internal/workflows/action", {
    method: "POST",
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const err = typeof res.body?.error === "string" ? res.body.error : `Workflow request failed (${res.status}).`;
    return { isError: true, text: err };
  }

  const body = (res.body ?? {}) as Record<string, unknown>;
  if (action === "list") {
    const list = Array.isArray(body.workflows) ? (body.workflows as Workflow[]) : [];
    if (list.length === 0) return { text: "No workflows configured yet." };
    return { text: `Workflows (${list.length}):\n${list.map(formatWorkflowSummary).join("\n")}` };
  }
  if (action === "get") {
    const w = body.workflow as Workflow | undefined;
    const runs = Array.isArray(body.runs) ? (body.runs as WorkflowRun[]) : [];
    if (!w) return { isError: true, text: "Workflow not found." };
    const stepsText = w.steps
      .map((s, idx) => `  ${idx + 1}. [${s.kind ?? "agent"}] ${s.name} (id=${s.id}${s.botId ? `, botId=${s.botId}` : ""}${s.dependsOn?.length ? `, dependsOn=${s.dependsOn.join(",")}` : ""}${s.onError === "continue" ? ", onError=continue" : ""})`)
      .join("\n");
    const runsText = runs.length ? `\nRecent runs:\n${runs.slice(0, 5).map((r) => formatRunSummary(r, false)).join("\n")}` : "";
    return { text: `${formatWorkflowSummary(w)}${w.description ? `\nDescription: ${w.description}` : ""}\nSteps:\n${stepsText}${runsText}` };
  }
  if (action === "create" || action === "update") {
    const w = body.workflow as Workflow | undefined;
    if (!w) return { isError: true, text: "Workflow save returned no workflow." };
    return { text: `${action === "create" ? "Created" : "Updated"} workflow:\n${formatWorkflowSummary(w)}` };
  }
  if (action === "delete") {
    return { text: `Deleted workflow ${String(body.workflowId ?? args.workflow_id ?? "")}.` };
  }
  if (action === "run") {
    const r = body.run as WorkflowRun | undefined;
    if (!r) return { isError: true, text: "Workflow run did not start." };
    return { text: `Started workflow run ${r.id} for "${r.workflowName}" (${r.steps.length} steps). Use workflow action="runs" with run_id="${r.id}" to inspect progress.` };
  }
  if (action === "cancel") {
    const r = body.run as WorkflowRun | undefined;
    return { text: r ? `Cancelled run ${r.id} (${r.workflowName}).` : "Run cancelled." };
  }
  if (action === "runs") {
    if (body.run) {
      return { text: formatRunSummary(body.run as WorkflowRun, true) };
    }
    const runs = Array.isArray(body.runs) ? (body.runs as WorkflowRun[]) : [];
    if (runs.length === 0) return { text: "No workflow runs recorded yet." };
    return { text: `Workflow runs (${runs.length}):\n${runs.map((r) => formatRunSummary(r, false)).join("\n")}` };
  }
  return { text: JSON.stringify(body) };
}
