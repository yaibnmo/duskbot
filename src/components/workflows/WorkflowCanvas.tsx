import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";

import {
  CheckCircle2,
  Clock,
  Crosshair,
  LayoutGrid,
  Loader2,
  Plus,
  X,
  XCircle,
  Zap,
  ZoomIn,
  ZoomOut,
} from "@/icons";
import { cn } from "@/lib/cn";
import type { Bot } from "@/state/store";
import {
  autoLayoutWorkflowSteps,
  getStepKind,
  wouldCreateCycle,
  type WorkflowConditionBranch,
  type WorkflowRun,
  type WorkflowStep,
  type WorkflowStepKind,
  type WorkflowStepPosition,
  type WorkflowStepRun,
  type WorkflowTrigger,
} from "../../../shared/workflows";
import { summarizeStep, WORKFLOW_BLOCK_BY_KIND, WORKFLOW_BLOCK_LIST } from "./workflowBlocks";

export const TRIGGER_NODE_ID = "__trigger__";

const TRIGGER_W = 220;
const TRIGGER_H = 96;
const NODE_W = 238;
const NODE_H = 110;
const CONDITION_H = 128;

export interface WorkflowCanvasEdge {
  id: string;
  fromId: string;
  toId: string;
  branch?: WorkflowConditionBranch;
  implicit?: boolean;
}

interface WorkflowCanvasProps {
  trigger: WorkflowTrigger;
  triggerLabel: string;
  enabled: boolean;
  triggerPosition?: WorkflowStepPosition;
  steps: WorkflowStep[];
  selectedNodeId: string | null;
  activeRun?: WorkflowRun | null;
  botNameById: Map<string, Bot>;
  onSelectNode: (id: string | null) => void;
  onMoveTrigger: (pos: WorkflowStepPosition) => void;
  onMoveStep: (stepId: string, pos: WorkflowStepPosition) => void;
  onConnect: (fromId: string, toId: string, branch?: WorkflowConditionBranch) => void;
  onDisconnect: (fromId: string, toId: string) => void;
  onAddBlock: (kind: WorkflowStepKind) => void;
  onAutoLayout: () => void;
  onDeleteStep: (stepId: string) => void;
}

function getNodeSize(step: WorkflowStep | null): { w: number; h: number } {
  if (!step) return { w: TRIGGER_W, h: TRIGGER_H };
  return getStepKind(step) === "condition" ? { w: NODE_W, h: CONDITION_H } : { w: NODE_W, h: NODE_H };
}

function getInputPortPos(pos: WorkflowStepPosition, step: WorkflowStep): { x: number; y: number } {
  const { h } = getNodeSize(step);
  return { x: pos.x, y: pos.y + h / 2 };
}

function getOutputPortPos(
  pos: WorkflowStepPosition,
  step: WorkflowStep | null,
  branch?: WorkflowConditionBranch,
): { x: number; y: number } {
  const { w, h } = getNodeSize(step);
  if (step && getStepKind(step) === "condition") {
    if (branch === "true") return { x: pos.x + w, y: pos.y + 46 };
    if (branch === "false") return { x: pos.x + w, y: pos.y + 92 };
  }
  return { x: pos.x + w, y: pos.y + h / 2 };
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): { d: string; midX: number; midY: number } {
  const dx = Math.max(56, Math.min(180, Math.abs(x2 - x1) * 0.52));
  const c1x = x1 + dx;
  const c1y = y1;
  const c2x = x2 - dx;
  const c2y = y2;
  const d = `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`;
  // Cubic Bezier midpoint at t = 0.5
  const midX = 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2;
  const midY = 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2;
  return { d, midX, midY };
}

function snap(v: number): number {
  return Math.round(v / 16) * 16;
}

export function WorkflowCanvas({
  trigger,
  triggerLabel,
  enabled,
  triggerPosition,
  steps,
  selectedNodeId,
  activeRun,
  botNameById,
  onSelectNode,
  onMoveTrigger,
  onMoveStep,
  onConnect,
  onDisconnect,
  onAddBlock,
  onAutoLayout,
  onDeleteStep,
}: WorkflowCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState({ x: 32, y: 40 });
  const [zoom, setZoom] = useState(1);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [wireDrag, setWireDrag] = useState<{
    fromId: string;
    branch?: WorkflowConditionBranch;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    hoverTargetId: string | null;
  } | null>(null);

  const dragStateRef = useRef<
    | { kind: "pan"; startClientX: number; startClientY: number; origPanX: number; origPanY: number }
    | { kind: "node"; nodeId: string; startClientX: number; startClientY: number; origX: number; origY: number; moved: boolean }
    | null
  >(null);

  // Compute resolved positions (falling back to deterministic DAG auto-layout for any unpositioned nodes)
  const fallbackLayout = useMemo(() => autoLayoutWorkflowSteps(steps), [steps]);

  const resolvedTriggerPos: WorkflowStepPosition = triggerPosition ?? fallbackLayout.triggerPosition;

  const posByStepId = useMemo(() => {
    const map = new Map<string, WorkflowStepPosition>();
    for (const step of steps) {
      map.set(step.id, step.position ?? fallbackLayout.positions[step.id] ?? { x: 340, y: 180 });
    }
    return map;
  }, [steps, fallbackLayout]);

  const stepById = useMemo(() => {
    const map = new Map<string, WorkflowStep>();
    for (const s of steps) map.set(s.id, s);
    return map;
  }, [steps]);

  const runStepById = useMemo(() => {
    const map = new Map<string, WorkflowStepRun>();
    for (const sr of activeRun?.steps ?? []) map.set(sr.stepId, sr);
    return map;
  }, [activeRun]);

  // Compute edges (explicit DAG or implicit sequential fallback)
  const edges: WorkflowCanvasEdge[] = useMemo(() => {
    const list: WorkflowCanvasEdge[] = [];
    const hasExplicitDeps = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
    if (!hasExplicitDeps) {
      if (steps.length > 0) {
        list.push({ id: `${TRIGGER_NODE_ID}->${steps[0].id}`, fromId: TRIGGER_NODE_ID, toId: steps[0].id, implicit: true });
      }
      for (let i = 1; i < steps.length; i++) {
        list.push({
          id: `${steps[i - 1].id}->${steps[i].id}`,
          fromId: steps[i - 1].id,
          toId: steps[i].id,
          implicit: true,
        });
      }
      return list;
    }

    for (const step of steps) {
      const deps = step.dependsOn ?? [];
      if (deps.length === 0) {
        list.push({ id: `${TRIGGER_NODE_ID}->${step.id}`, fromId: TRIGGER_NODE_ID, toId: step.id });
      } else {
        for (const depId of deps) {
          if (!stepById.has(depId)) continue;
          list.push({
            id: `${depId}->${step.id}`,
            fromId: depId,
            toId: step.id,
            branch: step.dependsOnBranches?.[depId],
          });
        }
      }
    }
    return list;
  }, [steps, stepById]);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan, zoom],
  );

  const fitView = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    let minX = resolvedTriggerPos.x;
    let minY = resolvedTriggerPos.y;
    let maxX = resolvedTriggerPos.x + TRIGGER_W;
    let maxY = resolvedTriggerPos.y + TRIGGER_H;
    for (const step of steps) {
      const p = posByStepId.get(step.id)!;
      const sz = getNodeSize(step);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + sz.w);
      maxY = Math.max(maxY, p.y + sz.h);
    }
    const padX = 72;
    const padY = 92;
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(160, maxY - minY);
    const scaleX = (rect.width - padX * 2) / contentW;
    const scaleY = (rect.height - padY * 2) / contentH;
    const nextZoom = Math.max(0.45, Math.min(1.15, Math.min(scaleX, scaleY)));
    const nextPanX = Math.round((rect.width - contentW * nextZoom) / 2 - minX * nextZoom);
    const nextPanY = Math.round((rect.height - contentH * nextZoom) / 2 - minY * nextZoom + 16);
    setZoom(nextZoom);
    setPan({ x: nextPanX, y: nextPanY });
  }, [resolvedTriggerPos, steps, posByStepId]);

  // Fit view when switching workflows (detected by first step id + step count change on fresh mount)
  const initializedRef = useRef(false);
  useEffect(() => {
    if (!initializedRef.current && containerRef.current) {
      initializedRef.current = true;
      fitView();
    }
  }, [fitView]);

  // Keyboard delete for selected block
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable) return;
      if (selectedEdgeId) {
        const edge = edges.find((ed) => ed.id === selectedEdgeId);
        if (edge && edge.fromId !== TRIGGER_NODE_ID) {
          e.preventDefault();
          onDisconnect(edge.fromId, edge.toId);
          setSelectedEdgeId(null);
        }
        return;
      }
      if (selectedNodeId && selectedNodeId !== TRIGGER_NODE_ID && steps.length > 1) {
        e.preventDefault();
        onDeleteStep(selectedNodeId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedNodeId, selectedEdgeId, edges, steps.length, onDeleteStep, onDisconnect]);

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest("[data-canvas-node],[data-canvas-control],[data-canvas-edge-btn]")) return;
    setSelectedEdgeId(null);
    onSelectNode(null);
    dragStateRef.current = {
      kind: "pan",
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wireDrag) {
      const world = screenToWorld(e.clientX, e.clientY);
      // Detect hover over any target node's input port (generous 28px hit radius)
      let hoverTargetId: string | null = null;
      for (const step of steps) {
        if (step.id === wireDrag.fromId) continue;
        const p = posByStepId.get(step.id)!;
        const port = getInputPortPos(p, step);
        const dist = Math.hypot(world.x - port.x, world.y - port.y);
        if (dist <= 30) {
          hoverTargetId = step.id;
          break;
        }
      }
      setWireDrag((prev) => (prev ? { ...prev, curX: world.x, curY: world.y, hoverTargetId } : null));
      return;
    }

    const drag = dragStateRef.current;
    if (!drag) return;
    if (drag.kind === "pan") {
      setPan({
        x: drag.origPanX + (e.clientX - drag.startClientX),
        y: drag.origPanY + (e.clientY - drag.startClientY),
      });
      return;
    }
    if (drag.kind === "node") {
      const dx = (e.clientX - drag.startClientX) / zoom;
      const dy = (e.clientY - drag.startClientY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
      const nextPos = { x: snap(drag.origX + dx), y: snap(drag.origY + dy) };
      if (drag.nodeId === TRIGGER_NODE_ID) {
        onMoveTrigger(nextPos);
      } else {
        onMoveStep(drag.nodeId, nextPos);
      }
    }
  };

  const handleCanvasPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wireDrag) {
      if (wireDrag.hoverTargetId) {
        const canConnect =
          wireDrag.fromId === TRIGGER_NODE_ID ||
          !wouldCreateCycle(steps, wireDrag.fromId, wireDrag.hoverTargetId);
        if (canConnect) {
          onConnect(wireDrag.fromId, wireDrag.hoverTargetId, wireDrag.branch);
        }
      }
      setWireDrag(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      return;
    }
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleNodePointerDown = (e: ReactPointerEvent<HTMLDivElement>, nodeId: string, origPos: WorkflowStepPosition) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-port]")) return;
    e.stopPropagation();
    setSelectedEdgeId(null);
    onSelectNode(nodeId);
    dragStateRef.current = {
      kind: "node",
      nodeId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: origPos.x,
      origY: origPos.y,
      moved: false,
    };
    containerRef.current?.setPointerCapture(e.pointerId);
  };

  const startWireDrag = (
    e: ReactPointerEvent<HTMLButtonElement>,
    fromId: string,
    startX: number,
    startY: number,
    branch?: WorkflowConditionBranch,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedEdgeId(null);
    setWireDrag({
      fromId,
      branch,
      startX,
      startY,
      curX: startX + 24,
      curY: startY,
      hoverTargetId: null,
    });
    containerRef.current?.setPointerCapture(e.pointerId);
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    const nextZoom = Math.max(0.4, Math.min(1.6, zoom * factor));
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const scaleRatio = nextZoom / zoom;
    setPan({
      x: mouseX - (mouseX - pan.x) * scaleRatio,
      y: mouseY - (mouseY - pan.y) * scaleRatio,
    });
    setZoom(nextZoom);
  };

  const zoomBy = (factor: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) {
      setZoom((z) => Math.max(0.4, Math.min(1.6, z * factor)));
      return;
    }
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.max(0.4, Math.min(1.6, zoom * factor));
    const ratio = nextZoom / zoom;
    setPan({ x: cx - (cx - pan.x) * ratio, y: cy - (cy - pan.y) * ratio });
    setZoom(nextZoom);
  };

  return (
    <div
      ref={containerRef}
      data-workflow-canvas
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handleCanvasPointerMove}
      onPointerUp={handleCanvasPointerUp}
      onWheel={handleWheel}
      className="relative flex-1 overflow-hidden select-none bg-app cursor-grab active:cursor-grabbing"
      style={{
        backgroundImage: "radial-gradient(circle, color-mix(in srgb, var(--color-ink-secondary, #888) 22%, transparent) 1px, transparent 1px)",
        backgroundSize: `${Math.max(12, 24 * zoom)}px ${Math.max(12, 24 * zoom)}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
      }}
    >
      {/* Top-left floating Block Palette */}
      <div
        data-canvas-control
        className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-1 rounded-xl border border-edge bg-card/95 p-1.5 shadow-sm backdrop-blur"
      >
        <span className="px-1.5 text-[11px] font-medium text-ink-secondary">Ajouter :</span>
        {WORKFLOW_BLOCK_LIST.map((meta) => {
          const Icon = meta.icon;
          return (
            <button
              key={meta.kind}
              type="button"
              title={`${meta.label} — ${meta.description}`}
              onClick={() => onAddBlock(meta.kind)}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-transparent px-2 text-[11.5px] font-medium text-ink transition-colors hover:border-edge hover:bg-ink/[0.06]"
            >
              <span className={cn("inline-flex size-4 items-center justify-center rounded", meta.badgeCls)}>
                <Icon size={11} />
              </span>
              <span>{meta.shortLabel}</span>
              <Plus size={10} className="text-ink-secondary" />
            </button>
          );
        })}
      </div>

      {/* Bottom-left Zoom & Layout toolbar */}
      <div
        data-canvas-control
        className="absolute bottom-3 left-3 z-20 flex items-center gap-1 rounded-xl border border-edge bg-card/95 p-1 shadow-sm backdrop-blur"
      >
        <button
          type="button"
          title="Dézoomer"
          onClick={() => zoomBy(0.85)}
          className="inline-flex size-7 items-center justify-center rounded-lg text-ink-secondary hover:bg-ink/[0.07] hover:text-ink"
        >
          <ZoomOut size={14} />
        </button>
        <button
          type="button"
          title="Réinitialiser le zoom à 100%"
          onClick={() => setZoom(1)}
          className="min-w-[44px] rounded-lg px-1.5 py-1 text-center text-[11px] font-medium tabular-nums text-ink-secondary hover:bg-ink/[0.07] hover:text-ink"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          title="Zoomer"
          onClick={() => zoomBy(1.18)}
          className="inline-flex size-7 items-center justify-center rounded-lg text-ink-secondary hover:bg-ink/[0.07] hover:text-ink"
        >
          <ZoomIn size={14} />
        </button>
        <div className="mx-0.5 h-4 w-px bg-edge" />
        <button
          type="button"
          title="Ajuster la vue au graphe"
          onClick={fitView}
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-ink-secondary hover:bg-ink/[0.07] hover:text-ink"
        >
          <Crosshair size={13} />
          Ajuster
        </button>
        <button
          type="button"
          title="Réorganiser automatiquement les blocs"
          onClick={() => {
            onAutoLayout();
            setTimeout(() => fitView(), 20);
          }}
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-ink-secondary hover:bg-ink/[0.07] hover:text-ink"
        >
          <LayoutGrid size={13} />
          Organiser
        </button>
      </div>

      {/* Subtle hint at bottom-right */}
      <div
        data-canvas-control
        className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-lg bg-card/80 px-2.5 py-1 text-[11px] text-ink-secondary backdrop-blur"
      >
        Glisse un point de sortie vers une entrée pour relier · Clique un fil pour le couper
      </div>

      {/* World transform layer */}
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
        }}
      >
        {/* SVG Edges Layer */}
        <svg
          className="pointer-events-none overflow-visible"
          width={1}
          height={1}
          style={{ position: "absolute", left: 0, top: 0 }}
        >
          <defs>
            <marker id="wf-arrow-default" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 1 1 L 9 5 L 1 9 z" fill="currentColor" />
            </marker>
            <marker id="wf-arrow-true" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 1 1 L 9 5 L 1 9 z" fill="#10b981" />
            </marker>
            <marker id="wf-arrow-false" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 1 1 L 9 5 L 1 9 z" fill="#f59e0b" />
            </marker>
            <marker id="wf-arrow-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 1 1 L 9 5 L 1 9 z" fill="var(--color-accent, #6366f1)" />
            </marker>
          </defs>

          {edges.map((edge) => {
            const fromStep = edge.fromId === TRIGGER_NODE_ID ? null : stepById.get(edge.fromId) ?? null;
            const toStep = stepById.get(edge.toId);
            if (!toStep) return null;
            const fromPos = edge.fromId === TRIGGER_NODE_ID ? resolvedTriggerPos : posByStepId.get(edge.fromId);
            const toPos = posByStepId.get(edge.toId);
            if (!fromPos || !toPos) return null;

            const p1 = getOutputPortPos(fromPos, fromStep, edge.branch);
            const p2 = getInputPortPos(toPos, toStep);
            const { d, midX, midY } = bezierPath(p1.x, p1.y, p2.x, p2.y);

            const isHovered = hoveredEdgeId === edge.id;
            const isSelected = selectedEdgeId === edge.id;
            const fromRun = edge.fromId === TRIGGER_NODE_ID ? undefined : runStepById.get(edge.fromId);
            const toRun = runStepById.get(edge.toId);
            const isActiveFlow = toRun?.status === "running" || (fromRun?.status === "completed" && toRun?.status === "completed");

            let stroke = "color-mix(in srgb, var(--color-ink-secondary, #888) 55%, transparent)";
            let marker = "url(#wf-arrow-default)";
            if (edge.branch === "true") {
              stroke = "#10b981";
              marker = "url(#wf-arrow-true)";
            } else if (edge.branch === "false") {
              stroke = "#f59e0b";
              marker = "url(#wf-arrow-false)";
            } else if (isSelected || isHovered || isActiveFlow) {
              stroke = "var(--color-accent, #6366f1)";
              marker = "url(#wf-arrow-accent)";
            }

            const canDelete = edge.fromId !== TRIGGER_NODE_ID;

            return (
              <g key={edge.id} className="pointer-events-auto">
                {/* Invisible wider hit area for easy clicking/hovering */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  className={canDelete ? "cursor-pointer" : "cursor-default"}
                  onMouseEnter={() => setHoveredEdgeId(edge.id)}
                  onMouseLeave={() => setHoveredEdgeId((prev) => (prev === edge.id ? null : prev))}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (canDelete) setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id));
                  }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isSelected || isHovered || isActiveFlow ? 2.6 : 2}
                  strokeDasharray={edge.fromId === TRIGGER_NODE_ID ? "5 4" : undefined}
                  markerEnd={marker}
                  className="pointer-events-none transition-colors"
                />
                {edge.branch && (
                  <g transform={`translate(${midX}, ${midY - (isHovered || isSelected ? 16 : 0)})`} className="pointer-events-none">
                    <rect
                      x={-16}
                      y={-9}
                      width={32}
                      height={18}
                      rx={9}
                      fill={edge.branch === "true" ? "#10b981" : "#f59e0b"}
                    />
                    <text
                      x={0}
                      y={3.5}
                      textAnchor="middle"
                      fontSize={10}
                      fontWeight={600}
                      fill="#ffffff"
                    >
                      {edge.branch === "true" ? "Oui" : "Non"}
                    </text>
                  </g>
                )}
                {canDelete && (isHovered || isSelected) && (
                  <g
                    data-canvas-edge-btn
                    transform={`translate(${midX}, ${midY})`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredEdgeId(edge.id)}
                    onMouseLeave={() => setHoveredEdgeId((prev) => (prev === edge.id ? null : prev))}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onDisconnect(edge.fromId, edge.toId);
                      setSelectedEdgeId(null);
                    }}
                  >
                    <circle r={10} fill="var(--color-card, #1e1e22)" stroke="var(--color-danger, #ef4444)" strokeWidth={1.5} />
                    <path d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5" stroke="var(--color-danger, #ef4444)" strokeWidth={1.6} strokeLinecap="round" />
                  </g>
                )}
              </g>
            );
          })}

          {/* Live wire preview while dragging */}
          {wireDrag && (() => {
            const { d } = bezierPath(wireDrag.startX, wireDrag.startY, wireDrag.curX, wireDrag.curY);
            const invalidTarget =
              wireDrag.hoverTargetId &&
              wireDrag.fromId !== TRIGGER_NODE_ID &&
              wouldCreateCycle(steps, wireDrag.fromId, wireDrag.hoverTargetId);
            const stroke = invalidTarget
              ? "#ef4444"
              : wireDrag.branch === "true"
                ? "#10b981"
                : wireDrag.branch === "false"
                  ? "#f59e0b"
                  : "var(--color-accent, #6366f1)";
            return (
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={2.5}
                strokeDasharray="6 4"
                className="pointer-events-none"
              />
            );
          })()}
        </svg>

        {/* Trigger Root Node */}
        <div
          data-canvas-node
          onPointerDown={(e) => handleNodePointerDown(e, TRIGGER_NODE_ID, resolvedTriggerPos)}
          style={{
            left: resolvedTriggerPos.x,
            top: resolvedTriggerPos.y,
            width: TRIGGER_W,
            height: TRIGGER_H,
          }}
          className={cn(
            "absolute flex flex-col justify-between rounded-xl border bg-card p-3 shadow-sm transition-shadow cursor-pointer",
            selectedNodeId === TRIGGER_NODE_ID
              ? "border-accent ring-2 ring-accent/35 shadow-md"
              : "border-edge hover:border-ink/30",
          )}
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
              {trigger.type === "schedule" ? <Clock size={13} /> : <Zap size={13} />}
            </span>
            <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Déclencheur</span>
            <span
              className={cn(
                "ms-auto inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                enabled ? "bg-emerald-500/15 text-emerald-500" : "bg-ink/[0.08] text-ink-secondary",
              )}
            >
              {enabled ? "Actif" : "Pause"}
            </span>
          </div>
          <div className="truncate text-[13px] font-semibold text-ink">{triggerLabel}</div>

          {/* Output Port */}
          <button
            type="button"
            data-port="out"
            title="Glisser vers un bloc pour le relier au déclencheur"
            onPointerDown={(e) => {
              const p = getOutputPortPos(resolvedTriggerPos, null);
              startWireDrag(e, TRIGGER_NODE_ID, p.x, p.y);
            }}
            className="absolute -right-[7px] top-1/2 flex size-3.5 -translate-y-1/2 items-center justify-center rounded-full border-2 border-card bg-accent transition-transform hover:scale-125 cursor-crosshair"
          />
        </div>

        {/* Step / Action Block Nodes */}
        {steps.map((step) => {
          const kind = getStepKind(step);
          const meta = WORKFLOW_BLOCK_BY_KIND[kind];
          const Icon = meta.icon;
          const pos = posByStepId.get(step.id)!;
          const size = getNodeSize(step);
          const isSelected = selectedNodeId === step.id;
          const stepRun = runStepById.get(step.id);
          const botName = step.botId ? botNameById.get(step.botId)?.name : undefined;
          const subtitle = summarizeStep(step, botName);

          const isWireTargetHover = wireDrag?.hoverTargetId === step.id;
          const isCycleBlocked =
            isWireTargetHover &&
            wireDrag &&
            wireDrag.fromId !== TRIGGER_NODE_ID &&
            wouldCreateCycle(steps, wireDrag.fromId, step.id);

          return (
            <div
              key={step.id}
              data-canvas-node
              onPointerDown={(e) => handleNodePointerDown(e, step.id, pos)}
              style={{
                left: pos.x,
                top: pos.y,
                width: size.w,
                height: size.h,
              }}
              className={cn(
                "group absolute flex flex-col rounded-xl border bg-card shadow-sm transition-shadow cursor-pointer",
                isSelected ? cn("border-accent ring-2 shadow-md", meta.ringCls) : "border-edge hover:border-ink/30",
                stepRun?.status === "running" && "ring-2 ring-accent animate-pulse",
                isWireTargetHover && (isCycleBlocked ? "border-danger ring-2 ring-danger/40" : "border-emerald-500 ring-2 ring-emerald-500/40"),
              )}
            >
              {/* Colored top strip */}
              <div className={cn("h-1 w-full rounded-t-[11px]", meta.accentBarCls)} />

              <div className="flex min-h-0 flex-1 flex-col justify-between p-3">
                <div className="flex items-center gap-2">
                  <span className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-lg", meta.badgeCls)}>
                    <Icon size={13} />
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
                    {meta.shortLabel}
                  </span>

                  {/* Live run status indicator */}
                  {stepRun && (
                    <span className="ms-auto inline-flex items-center gap-1 text-[10px] font-medium">
                      {stepRun.status === "running" && <Loader2 size={12} className="animate-spin text-accent" />}
                      {stepRun.status === "completed" && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-500">
                          <CheckCircle2 size={12} />
                          {kind === "condition" && stepRun.branchResult !== undefined ? (stepRun.branchResult ? "Oui" : "Non") : null}
                        </span>
                      )}
                      {stepRun.status === "failed" && <XCircle size={12} className="text-danger" />}
                      {stepRun.status === "skipped" && <span className="rounded bg-amber-500/15 px-1 text-amber-500">Ignoré</span>}
                    </span>
                  )}

                  {!stepRun && steps.length > 1 && (
                    <button
                      type="button"
                      title="Supprimer ce bloc"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onDeleteStep(step.id);
                      }}
                      className="ms-auto rounded p-0.5 text-ink-secondary opacity-0 transition-opacity hover:bg-danger/10 hover:text-danger group-hover:opacity-100"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-ink">{step.name}</div>
                  <div className="mt-0.5 truncate text-[11.5px] text-ink-secondary">{subtitle}</div>
                </div>
              </div>

              {/* Input Port (Left) */}
              <div
                data-port="in"
                title="Entrée du bloc"
                className={cn(
                  "absolute -left-[7px] top-1/2 size-3.5 -translate-y-1/2 rounded-full border-2 border-card transition-transform",
                  isWireTargetHover
                    ? isCycleBlocked
                      ? "scale-150 bg-danger"
                      : "scale-150 bg-emerald-500"
                    : wireDrag && wireDrag.fromId !== step.id
                      ? "scale-125 bg-accent/80"
                      : "bg-ink-secondary/60",
                )}
              />

              {/* Output Port(s) (Right) */}
              {kind === "condition" ? (
                <>
                  {/* True branch ("Oui") */}
                  <div className="pointer-events-none absolute right-2.5 top-[38px] text-[10px] font-semibold text-emerald-500">
                    Oui
                  </div>
                  <button
                    type="button"
                    data-port="out-true"
                    title="Branche Oui — glisser vers le bloc suivant"
                    onPointerDown={(e) => {
                      const p = getOutputPortPos(pos, step, "true");
                      startWireDrag(e, step.id, p.x, p.y, "true");
                    }}
                    className="absolute -right-[7px] top-[46px] flex size-3.5 -translate-y-1/2 items-center justify-center rounded-full border-2 border-card bg-emerald-500 transition-transform hover:scale-125 cursor-crosshair"
                  />

                  {/* False branch ("Non") */}
                  <div className="pointer-events-none absolute right-2.5 top-[84px] text-[10px] font-semibold text-amber-500">
                    Non
                  </div>
                  <button
                    type="button"
                    data-port="out-false"
                    title="Branche Non — glisser vers le bloc suivant"
                    onPointerDown={(e) => {
                      const p = getOutputPortPos(pos, step, "false");
                      startWireDrag(e, step.id, p.x, p.y, "false");
                    }}
                    className="absolute -right-[7px] top-[92px] flex size-3.5 -translate-y-1/2 items-center justify-center rounded-full border-2 border-card bg-amber-500 transition-transform hover:scale-125 cursor-crosshair"
                  />
                </>
              ) : (
                <button
                  type="button"
                  data-port="out"
                  title="Glisser vers un autre bloc pour les relier"
                  onPointerDown={(e) => {
                    const p = getOutputPortPos(pos, step);
                    startWireDrag(e, step.id, p.x, p.y);
                  }}
                  className="absolute -right-[7px] top-1/2 flex size-3.5 -translate-y-1/2 items-center justify-center rounded-full border-2 border-card bg-ink-secondary/80 transition-transform hover:scale-125 hover:bg-accent cursor-crosshair"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
