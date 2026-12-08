import { GitBranch } from "@/icons";
import { cn } from "@/lib/cn";
import { setSidebarFilter, type SidebarFilter } from "@/lib/perso-look";
import { useStore } from "@/state/store";
import { Icon } from "./Icon";

/** OpenBot's "All / Unread" switch over the bot list, plus the Workflows tab and a button that names a new, empty section. */
export function SidebarFilterTabs({ filter, unread, onNewSection }: {
  filter: SidebarFilter;
  unread: number;
  onNewSection?: () => void;
}) {
  const { state, dispatch } = useStore();
  const workflowsOpen = state.activeView === "workflows";
  const runningWorkflows = state.workflowRuns.some((r) => r.status === "running");

  const tab = (value: SidebarFilter, label: string, count?: number) => {
    const selected = !workflowsOpen && filter === value;
    return (
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        data-sidebar-filter={value}
        onClick={() => {
          setSidebarFilter(value);
          if (workflowsOpen) dispatch({ type: "showChat" });
        }}
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium leading-none transition-colors duration-150",
          selected ? "bg-ink/[0.09] text-ink" : "text-ink-secondary hover:bg-ink/[0.05] hover:text-ink",
        )}
      >
        {label}
        {count !== undefined && count > 0 && (
          <span className="min-w-[18px] rounded-full bg-[var(--color-unread,var(--color-accent))] px-1.5 py-[2px] text-center text-[11px] font-semibold leading-none text-white tabular-nums">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
    );
  };
  return (
    <div data-sidebar-filter-tabs className="flex items-center gap-1 px-3 pb-2 pt-0.5">
      <div role="tablist" aria-label="Filtrer les bots" className="flex items-center gap-1">
        {tab("all", "Tout")}
        {tab("unread", "Non lu", unread)}
        <button
          type="button"
          role="tab"
          aria-selected={workflowsOpen}
          data-sidebar-workflows-tab
          onClick={() => dispatch({ type: workflowsOpen ? "showChat" : "showWorkflows" })}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium leading-none transition-colors duration-150",
            workflowsOpen ? "bg-ink/[0.09] text-ink" : "text-ink-secondary hover:bg-ink/[0.05] hover:text-ink",
          )}
        >
          <GitBranch size={13} />
          Workflows
          {runningWorkflows && <span className="size-1.5 rounded-full bg-accent animate-pulse" />}
        </button>
      </div>
      {onNewSection && (
        <button
          type="button"
          onClick={onNewSection}
          title="Nouvelle section"
          aria-label="Nouvelle section"
          className="ms-auto flex size-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          <Icon name="folder-plus" size={15} />
        </button>
      )}
    </div>
  );
}

export function SidebarUnreadEmpty() {
  return (
    <div data-sidebar-unread-empty className="flex flex-col items-center gap-1 px-4 py-8 text-center">
      <span className="text-[14px] font-medium text-ink">Tout est lu</span>
      <span className="text-[13px] text-ink-secondary">Les bots avec du nouveau apparaîtront ici.</span>
    </div>
  );
}
