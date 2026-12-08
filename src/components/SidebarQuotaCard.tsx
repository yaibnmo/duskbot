import { useCallback, useEffect, useState } from "react";

import { cn } from "@/lib/cn";
import { shownShare, useUsageDisplay, type UsageDisplay } from "@/lib/usage-display";
import { api, useStore } from "@/state/store";
import { ProviderMark } from "./ProviderIcons";

/**
 * The always-visible plan quota card that takes Give feedback's place at the foot of the sidebar: one line per signed-in
 * paid AI plan (Claude, Gemini...), as two rings: outer = 5-hour window, inner = week. A press opens Settings > Usage.
 */

interface PlanWindow { available: boolean; usedPercent: number | null; resetsAt: string | null }
interface PlanProvider {
  id: string;
  name: string;
  driver: string;
  plan: string | null;
  ok: boolean;
  error: string | null;
  fiveHour: PlanWindow;
  weekly: PlanWindow;
}
interface PlanUsageReport { fetchedAt: string; providers: PlanProvider[] }

const DRIVER_MARK: Record<string, string> = {
  claude: "claudeAgent",
  codex: "codex",
  grok: "grok",
  antigravity: "antigravityAgent",
  cursor: "cursorAgent",
  opencode: "opencodeGo",
};

const REFRESH_MS = 2 * 60_000;

function readable(window: PlanWindow | undefined): number | null {
  if (!window?.available || window.usedPercent === null || !Number.isFinite(window.usedPercent)) return null;
  return Math.min(100, Math.max(0, window.usedPercent));
}

function tone(used: number): "ok" | "warn" | "out" {
  if (used >= 90) return "out";
  if (used >= 70) return "warn";
  return "ok";
}

function resetIn(at: string | null, now: number): string | null {
  if (!at) return null;
  const when = Date.parse(at);
  if (!Number.isFinite(when) || when <= now) return null;
  const minutes = Math.max(1, Math.floor((when - now) / 60_000));
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} j ${hours} h` : `${days} j`;
  if (hours > 0) return mins > 0 ? `${hours} h ${String(mins).padStart(2, "0")}` : `${hours} h`;
  return `${mins} min`;
}

const TONE_STROKE = { ok: "stroke-ink/70", warn: "stroke-[#e0a325]", out: "stroke-danger" } as const;

/** One circle: track plus the used (or left) arc, starting at twelve o'clock. */
function Arc({ radius, width, share, level }: { radius: number; width: number; share: number | null; level: "ok" | "warn" | "out" }) {
  const length = 2 * Math.PI * radius;
  return <>
    <circle cx={18} cy={18} r={radius} fill="none" strokeWidth={width} className="stroke-ink/[0.09]" />
    {share !== null && share > 0 && <circle cx={18} cy={18} r={radius} fill="none" strokeWidth={width} strokeLinecap="round"
      className={cn("transition-[stroke-dashoffset] duration-300", TONE_STROKE[level])}
      strokeDasharray={length} strokeDashoffset={length * (1 - Math.max(3, share) / 100)} transform="rotate(-90 18 18)" />}
  </>;
}

/** Outer ring = the 5-hour window, inner ring = the week, the provider's mark in the middle (as on the mockup). */
function Rings({ five, week, display, driver, compact = false }: { five: number | null; week: number | null; display: UsageDisplay; driver: string; compact?: boolean }) {
  return (
    <span className={cn("relative inline-flex shrink-0 items-center justify-center", compact ? "size-8" : "size-9")}>
      <svg viewBox="0 0 36 36" className={cn("absolute inset-0", compact ? "size-8" : "size-9")} aria-hidden="true">
        <Arc radius={16} width={3} share={five === null ? null : shownShare(five, display)} level={tone(five ?? 0)} />
        <Arc radius={11.5} width={2.5} share={week === null ? null : shownShare(week, display)} level={tone(week ?? 0)} />
      </svg>
      <ProviderMark driverKind={DRIVER_MARK[driver] ?? driver} size={compact ? 11 : 12} className="relative" />
    </span>
  );
}

function ProviderTile({ provider, display, now }: { provider: PlanProvider; display: UsageDisplay; now: number }) {
  const five = readable(provider.fiveHour);
  const week = readable(provider.weekly);
  const verb = display === "left" ? "restant" : "utilisé";
  const fiveReset = resetIn(provider.fiveHour?.resetsAt ?? null, now);
  const weekReset = resetIn(provider.weekly?.resetsAt ?? null, now);
  // the line under the name follows the 5-hour window while one is open, else the week's
  const main = five ?? week ?? 0;
  const mainReset = five !== null ? fiveReset : weekReset;
  const level = tone(main);
  const title = [
    five !== null ? `5 h : ${Math.round(shownShare(five, display))} % ${verb}${fiveReset ? `, reset dans ${fiveReset}` : ""}` : "5 h : pas de session en cours",
    week !== null ? `Semaine : ${Math.round(shownShare(week, display))} % ${verb}${weekReset ? `, reset dans ${weekReset}` : ""}` : null,
  ].filter(Boolean).join("\n");
  const name = provider.plan ? `${provider.name} ${provider.plan}` : provider.name;
  return (
    <div data-quota-provider={provider.id} title={title} className="flex min-w-0 flex-1 basis-[46%] items-center gap-2">
      <Rings five={five} week={week} display={display} driver={provider.driver} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[13px] font-medium leading-4 text-ink">{name}</span>
        <span className={cn("truncate text-[11.5px] tabular-nums leading-4", level === "out" ? "text-danger" : "text-ink-secondary")}>
          {Math.round(shownShare(main, display))} %{five === null ? " sem." : ""}{mainReset ? ` · reset ${mainReset}` : ""}
        </span>
      </span>
    </div>
  );
}

/** Only plans that are signed in, paid for and gave a reading: a free tier, a lost sign-in or no numbers stays off the card. */
export function shownPlans(providers: PlanProvider[]): PlanProvider[] {
  return providers.filter((provider) => provider.ok && !provider.error
    && !/^free$/i.test((provider.plan ?? "").trim())
    && (readable(provider.fiveHour) !== null || readable(provider.weekly) !== null));
}

/** Reads the plans in the background, again every two minutes and when the window comes back to the front. */
export function usePlanReport(enabled: boolean): PlanUsageReport | null {
  const [report, setReport] = useState<PlanUsageReport | null>(null);
  const load = useCallback(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    void api<PlanUsageReport>("/api/plan-usage", { background: true })
      .then((next) => { if (next && Array.isArray(next.providers)) setReport(next); })
      .catch(() => { /* keep the last good numbers; the card hides when it never had any */ });
  }, []);
  useEffect(() => {
    if (!enabled) return;
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", load); };
  }, [enabled, load]);
  return enabled ? report : null;
}

export function SidebarQuotaCard({ className }: { className?: string }) {
  const { dispatch } = useStore();
  const remote = typeof window !== "undefined" && window.duskDesktop?.remoteClient?.active === true;
  const report = usePlanReport(!remote);
  const display = useUsageDisplay();
  const providers = shownPlans(report?.providers ?? []).slice(0, 4);
  if (!providers.length) return null;
  const now = Date.now();
  return (
    <button type="button" data-sidebar-quota=""
      onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "usage" })}
      title="Ouvrir l'utilisation"
      className={cn("flex w-full flex-wrap gap-x-3 gap-y-2 rounded-[14px] border border-ink/[0.08] bg-ink/[0.025] px-2.5 py-2 text-start transition-colors hover:bg-ink/[0.05]", className)}>
      {providers.map((provider) => <ProviderTile key={provider.id} provider={provider} display={display} now={now} />)}
    </button>
  );
}

/** Compact quota rings for the collapsed sidebar rail: one ring icon per connected paid plan. */
export function SidebarQuotaRail() {
  const { dispatch } = useStore();
  const remote = typeof window !== "undefined" && window.duskDesktop?.remoteClient?.active === true;
  const report = usePlanReport(!remote);
  const display = useUsageDisplay();
  const providers = shownPlans(report?.providers ?? []).slice(0, 4);
  if (!providers.length) return null;
  const now = Date.now();
  const verb = display === "left" ? "restant" : "utilisé";
  const summary = providers.map((provider) => {
    const five = readable(provider.fiveHour);
    const week = readable(provider.weekly);
    const fiveReset = resetIn(provider.fiveHour?.resetsAt ?? null, now);
    const weekReset = resetIn(provider.weekly?.resetsAt ?? null, now);
    const name = provider.plan ? `${provider.name} ${provider.plan}` : provider.name;
    const parts = [
      five !== null ? `5 h : ${Math.round(shownShare(five, display))} % ${verb}${fiveReset ? ` (reset ${fiveReset})` : ""}` : null,
      week !== null ? `Sem. : ${Math.round(shownShare(week, display))} % ${verb}${weekReset ? ` (reset ${weekReset})` : ""}` : null,
    ].filter(Boolean).join(" · ");
    return `${name} : ${parts}`;
  }).join("\n");
  return (
    <button
      type="button"
      data-sidebar-rail-quota=""
      aria-label="Quotas d'utilisation"
      title={summary}
      onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "usage" })}
      className="flex flex-col items-center gap-1 rounded-full border border-ink/[0.08] bg-ink/[0.025] p-1 transition-colors hover:bg-ink/[0.06]"
    >
      {providers.map((provider) => (
        <Rings
          key={provider.id}
          five={readable(provider.fiveHour)}
          week={readable(provider.weekly)}
          display={display}
          driver={provider.driver}
          compact
        />
      ))}
    </button>
  );
}
