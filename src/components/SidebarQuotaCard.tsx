import { useCallback, useEffect, useState } from "react";

import { cn } from "@/lib/cn";
import { shownShare, useUsageDisplay, type UsageDisplay } from "@/lib/usage-display";
import { api, useStore } from "@/state/store";
import { ProviderMark } from "./ProviderIcons";

/**
 * The always-visible plan quota card that takes Give feedback's place at the foot of the sidebar: one line per signed-in
 * AI plan (Claude, Gemini, Codex...), with its 5-hour and weekly windows. A press opens Settings > Usage.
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

function Bar({ used, display, label }: { used: number; display: UsageDisplay; label: string }) {
  const level = tone(used);
  const shown = shownShare(used, display);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5" title={label}>
      <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shown)}
        className="h-[5px] min-w-0 flex-1 overflow-hidden rounded-full bg-ink/[0.08]">
        <span className={cn("block h-full rounded-full transition-[width] duration-300",
          level === "out" ? "bg-danger" : level === "warn" ? "bg-[#e0a325]" : "bg-ink/60")}
          style={{ width: `${Math.max(shown > 0 ? 3 : 0, shown)}%` }} />
      </span>
      <span className={cn("w-8 shrink-0 text-end text-[11px] tabular-nums leading-none",
        level === "out" ? "text-danger" : "text-ink-secondary")}>{Math.round(shown)}%</span>
    </span>
  );
}

function ProviderLine({ provider, display, now }: { provider: PlanProvider; display: UsageDisplay; now: number }) {
  const five = readable(provider.fiveHour);
  const week = readable(provider.weekly);
  const verb = display === "left" ? "restant" : "utilisé";
  const fiveReset = resetIn(provider.fiveHour?.resetsAt ?? null, now);
  const weekReset = resetIn(provider.weekly?.resetsAt ?? null, now);
  return (
    <div data-quota-provider={provider.id} className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <ProviderMark driverKind={DRIVER_MARK[provider.driver] ?? provider.driver} size={13} className="shrink-0" />
        <span className="min-w-0 truncate text-[13px] font-medium leading-4 text-ink">{provider.name}</span>
        {provider.plan && <span className="shrink-0 truncate text-[11px] leading-4 text-ink-tertiary">{provider.plan}</span>}
      </div>
      {!provider.ok ? (
        <span className="text-[12px] leading-4 text-ink-secondary">À reconnecter</span>
      ) : five === null && week === null ? (
        <span className="text-[12px] leading-4 text-ink-secondary">Pas de limite lue</span>
      ) : (
        <div className="flex items-center gap-2.5">
          {five !== null && <span className="flex min-w-0 flex-1 items-center gap-1">
            <span className="shrink-0 text-[11px] text-ink-tertiary">5 h</span>
            <Bar used={five} display={display} label={`5 h : ${Math.round(shownShare(five, display))} % ${verb}${fiveReset ? `, reset dans ${fiveReset}` : ""}`} />
          </span>}
          {week !== null && <span className="flex min-w-0 flex-1 items-center gap-1">
            <span className="shrink-0 text-[11px] text-ink-tertiary">7 j</span>
            <Bar used={week} display={display} label={`Semaine : ${Math.round(shownShare(week, display))} % ${verb}${weekReset ? `, reset dans ${weekReset}` : ""}`} />
          </span>}
        </div>
      )}
    </div>
  );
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
  const providers = (report?.providers ?? []).filter((provider) => provider.ok || provider.error).slice(0, 4);
  if (!providers.length) return null;
  const now = Date.now();
  return (
    <button type="button" data-sidebar-quota=""
      onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "usage" })}
      title="Ouvrir l'utilisation"
      className={cn("flex w-full flex-col gap-2 rounded-[12px] border border-ink/[0.08] bg-ink/[0.025] px-3 py-2.5 text-start transition-colors hover:bg-ink/[0.05]", className)}>
      {providers.map((provider) => <ProviderLine key={provider.id} provider={provider} display={display} now={now} />)}
    </button>
  );
}
