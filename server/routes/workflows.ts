import type { IncomingMessage, ServerResponse } from "node:http";

import type { WorkflowInput, WorkflowPatch } from "../../shared/workflows.ts";
import type { json as sendJson } from "../harness/http.ts";
import { WorkflowError, type WorkflowManager } from "../workflows.ts";
import { PASS } from "./table.ts";

export interface WorkflowRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  url: URL;
  json: typeof sendJson;
  readBody: (req: IncomingMessage) => Promise<unknown>;
}

export interface InternalWorkflowContext {
  res: ServerResponse;
  method: string;
  path: string;
  botId: string;
  threadId: string;
  json: typeof sendJson;
  readBody: () => Promise<unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function sendWorkflowError(res: ServerResponse, json: typeof sendJson, error: unknown): void {
  if (error instanceof WorkflowError) {
    json(res, error.status, { error: error.message });
    return;
  }
  json(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

export function createWorkflowRoutes(getManager: () => WorkflowManager | null) {
  return async (ctx: WorkflowRouteContext): Promise<typeof PASS | void> => {
    const { method, path, res, req, url, json, readBody } = ctx;
    if (!path.startsWith("/api/workflows")) return PASS;
    const manager = getManager();
    if (!manager) return void json(res, 503, { error: "Le moteur de workflows n'est pas prêt." });

    try {
      if (path === "/api/workflows" && method === "GET") {
        const workflowId = url.searchParams.get("workflowId") || undefined;
        return void json(res, 200, {
          workflows: manager.listWorkflows(),
          runs: manager.listRuns(workflowId),
        });
      }
      if (path === "/api/workflows" && method === "POST") {
        const body = asRecord(await readBody(req));
        const workflow = manager.createWorkflow(body as unknown as WorkflowInput, "user");
        return void json(res, 201, { workflow });
      }
      const cancelMatch = path.match(/^\/api\/workflows\/runs\/([\w-]+)\/cancel$/);
      if (cancelMatch && method === "POST") {
        const run = await manager.cancelRun(cancelMatch[1]);
        return void (run ? json(res, 200, { run }) : json(res, 404, { error: "Exécution introuvable." }));
      }
      const runMatch = path.match(/^\/api\/workflows\/([\w-]+)\/run$/);
      if (runMatch && method === "POST") {
        const body = asRecord(await readBody(req).catch(() => ({})));
        const input = typeof body.input === "string" ? body.input : undefined;
        const run = manager.startRun(runMatch[1], { input, triggerSource: "manual" });
        return void json(res, 201, { run });
      }
      const itemMatch = path.match(/^\/api\/workflows\/([\w-]+)$/);
      if (itemMatch) {
        const id = itemMatch[1];
        if (method === "GET") {
          const workflow = manager.getWorkflow(id);
          return void (workflow
            ? json(res, 200, { workflow, runs: manager.listRuns(id) })
            : json(res, 404, { error: "Workflow introuvable." }));
        }
        if (method === "PATCH") {
          const body = asRecord(await readBody(req));
          const workflow = manager.updateWorkflow(id, body as unknown as WorkflowPatch);
          return void json(res, 200, { workflow });
        }
        if (method === "DELETE") {
          const removed = manager.deleteWorkflow(id);
          return void (removed ? json(res, 200, { ok: true }) : json(res, 404, { error: "Workflow introuvable." }));
        }
      }
      return PASS;
    } catch (error) {
      sendWorkflowError(res, json, error);
    }
  };
}

export interface InternalWorkflowDeps {
  getManager: () => WorkflowManager | null;
  resolveBotId: (botRef: string, fallbackBotId: string) => string | null;
}

function mapInternalStep(
  step: unknown,
  fallbackBotId: string,
  resolveBotId: (botRef: string, fallback: string) => string | null,
): Record<string, unknown> {
  const s = asRecord(step);
  const rawKind = typeof s.kind === "string" ? s.kind.trim().toLowerCase() : "agent";
  const isAgent = !rawKind || rawKind === "agent";
  let botId: string | undefined;
  if (isAgent) {
    const rawBot = typeof s.bot_id === "string" ? s.bot_id : typeof s.botId === "string" ? s.botId : fallbackBotId;
    const resolved = resolveBotId(rawBot, fallbackBotId);
    if (!resolved) throw new WorkflowError(`Bot introuvable : "${rawBot}". Utilise list_bots pour les IDs valides.`, 400);
    botId = resolved;
  }
  return {
    ...s,
    ...(botId ? { botId } : {}),
    ...(s.on_error !== undefined ? { onError: s.on_error } : {}),
    ...(s.timeout_minutes !== undefined ? { timeoutMinutes: s.timeout_minutes } : {}),
    ...(s.depends_on !== undefined ? { dependsOn: s.depends_on } : {}),
    ...(s.depends_on_branches !== undefined ? { dependsOnBranches: s.depends_on_branches } : {}),
    ...(s.delay_seconds !== undefined ? { delaySeconds: s.delay_seconds } : {}),
    ...(s.http_method !== undefined ? { httpMethod: s.http_method } : {}),
    ...(s.http_url !== undefined ? { httpUrl: s.http_url } : {}),
    ...(s.http_headers !== undefined ? { httpHeaders: s.http_headers } : {}),
    ...(s.http_body !== undefined ? { httpBody: s.http_body } : {}),
  };
}

export function createInternalWorkflowRoutes(deps: InternalWorkflowDeps) {
  return async (ctx: InternalWorkflowContext): Promise<typeof PASS | void> => {
    const { method, path, res, botId, threadId, json, readBody } = ctx;
    if (!path.startsWith("/api/internal/workflows")) return PASS;
    const manager = deps.getManager();
    if (!manager) return void json(res, 503, { error: "Workflow engine is not ready." });

    try {
      if (path === "/api/internal/workflows" && method === "GET") {
        return void json(res, 200, {
          workflows: manager.listWorkflows(),
          runs: manager.listRuns(undefined, 20),
        });
      }
      if (path === "/api/internal/workflows/action" && method === "POST") {
        const body = asRecord(await readBody());
        const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";

        if (action === "list") {
          return void json(res, 200, { workflows: manager.listWorkflows() });
        }
        if (action === "get") {
          const id = typeof body.workflow_id === "string" ? body.workflow_id.trim() : "";
          const workflow = id ? manager.getWorkflow(id) : null;
          if (!workflow) return void json(res, 404, { error: "Workflow introuvable. Appelle action=list pour voir les IDs." });
          return void json(res, 200, { workflow, runs: manager.listRuns(id, 10) });
        }
        if (action === "runs") {
          const runId = typeof body.run_id === "string" ? body.run_id.trim() : "";
          if (runId) {
            const run = manager.getRun(runId);
            if (!run) return void json(res, 404, { error: "Exécution introuvable." });
            return void json(res, 200, { run });
          }
          const workflowId = typeof body.workflow_id === "string" && body.workflow_id.trim() ? body.workflow_id.trim() : undefined;
          return void json(res, 200, { runs: manager.listRuns(workflowId, 15) });
        }
        if (action === "create") {
          const rawSteps = Array.isArray(body.steps) ? body.steps : [];
          const resolvedSteps = rawSteps.map((step) => mapInternalStep(step, botId, deps.resolveBotId));
          const workflow = manager.createWorkflow({
            name: String(body.name ?? ""),
            description: typeof body.description === "string" ? body.description : undefined,
            enabled: body.enabled !== false,
            trigger: body.trigger as WorkflowInput["trigger"],
            triggerPosition: (body.trigger_position ?? body.triggerPosition) as WorkflowInput["triggerPosition"],
            steps: resolvedSteps as unknown as WorkflowInput["steps"],
            maxConcurrentRuns: typeof body.max_concurrent_runs === "number" ? body.max_concurrent_runs : undefined,
          }, botId);
          return void json(res, 201, { workflow });
        }
        if (action === "update") {
          const id = typeof body.workflow_id === "string" ? body.workflow_id.trim() : "";
          if (!id) return void json(res, 400, { error: "workflow_id requis pour action=update." });
          const patch: WorkflowPatch = {};
          if (typeof body.name === "string") patch.name = body.name;
          if (typeof body.description === "string") patch.description = body.description;
          if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
          if (body.trigger !== undefined) patch.trigger = body.trigger as WorkflowPatch["trigger"];
          if (body.trigger_position !== undefined || body.triggerPosition !== undefined) {
            patch.triggerPosition = (body.trigger_position ?? body.triggerPosition) as WorkflowPatch["triggerPosition"];
          }
          if (Array.isArray(body.steps)) {
            patch.steps = body.steps.map((step) => mapInternalStep(step, botId, deps.resolveBotId)) as unknown as WorkflowPatch["steps"];
          }
          const workflow = manager.updateWorkflow(id, patch);
          return void json(res, 200, { workflow });
        }
        if (action === "delete") {
          const id = typeof body.workflow_id === "string" ? body.workflow_id.trim() : "";
          if (!id) return void json(res, 400, { error: "workflow_id requis pour action=delete." });
          const removed = manager.deleteWorkflow(id);
          if (!removed) return void json(res, 404, { error: "Workflow introuvable." });
          return void json(res, 200, { deleted: true, workflowId: id });
        }
        if (action === "run") {
          const id = typeof body.workflow_id === "string" ? body.workflow_id.trim() : "";
          if (!id) return void json(res, 400, { error: "workflow_id requis pour action=run." });
          const input = typeof body.input === "string" ? body.input : undefined;
          const run = manager.startRun(id, {
            input,
            triggerSource: "bot",
            triggeredByBotId: botId,
            callerThreadId: threadId,
          });
          return void json(res, 201, { run });
        }
        if (action === "cancel") {
          const runId = typeof body.run_id === "string" ? body.run_id.trim() : "";
          if (!runId) return void json(res, 400, { error: "run_id requis pour action=cancel." });
          const run = await manager.cancelRun(runId);
          if (!run) return void json(res, 404, { error: "Exécution introuvable." });
          return void json(res, 200, { run });
        }
        return void json(res, 400, { error: `Action inconnue : "${action}". Utilise list, get, create, update, delete, run, runs ou cancel.` });
      }
      return PASS;
    } catch (error) {
      sendWorkflowError(res, json, error);
    }
  };
}
