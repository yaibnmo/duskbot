import { useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { useCopyFeedback } from "@/lib/copy-text";
import { parseTableFile } from "@/lib/table-data";
import { CodeBlock } from "./CodeBlock";
import { htmlPreviewDocument } from "./HtmlFilePreview";
import { Icon, type IconName } from "./Icon";
import { RichTable, TableDialog } from "./RichTable";

/**
 * Inline previews for fenced blocks in a reply (the OpenBot message types): ```chart, ```csv / ```tsv, ```diff,
 * ```html and ```pr. Anything that does not parse (a reply still streaming, a bad spec) falls back to the plain code
 * block, so a preview never hides what the bot wrote.
 */

export const PREVIEW_LANGS: ReadonlySet<string> = new Set(["chart", "csv", "tsv", "diff", "patch", "html", "pr"]);

const PALETTE = ["#4f7cff", "#f2994a", "#27ae60", "#eb5757", "#9b51e0", "#2d9cdb", "#f2c94c", "#6fcf97"];

function PreviewFrame({ label, icon, code, lang, initial = "preview", children, expanded }: {
  label: string;
  icon: IconName;
  code: string;
  lang: string;
  initial?: "preview" | "code";
  children: ReactNode;
  /** what the full-screen view shows; the preview itself when omitted */
  expanded?: ReactNode;
}) {
  const [mode, setMode] = useState(initial);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const { state: copied, copy } = useCopyFeedback(code);
  const key = "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink";
  return (
    <div data-message-preview={lang} dir="ltr" className="my-2.5 overflow-hidden rounded-xl border border-ink/[0.08] bg-ink/[0.02]">
      <div className="flex items-center gap-1 border-b border-ink/[0.06] px-2.5 py-1.5">
        <Icon name={icon} size={14} />
        <span className="me-auto ms-1 truncate text-[13px] font-medium text-ink">{label}</span>
        <div role="tablist" className="flex items-center rounded-md bg-ink/[0.04] p-0.5">
          {(["preview", "code"] as const).map((value) => (
            <button key={value} type="button" role="tab" aria-selected={mode === value} onClick={() => setMode(value)}
              className={cn("h-5 rounded px-2 text-[12px]", mode === value ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink")}>
              {value === "preview" ? "Aperçu" : "Code"}
            </button>
          ))}
        </div>
        <button type="button" className={key} onClick={copy} aria-label="Copier">
          <Icon name={copied === "copied" ? "check" : "copy"} size={13} />
          {copied === "copied" ? "Copié" : copied === "failed" ? "Échec" : "Copier"}
        </button>
        <button ref={opener} type="button" className={key} onClick={() => setOpen(true)} aria-label="Agrandir" title="Agrandir">
          <Icon name="arrows-expand" size={13} />
        </button>
      </div>
      {mode === "preview" ? children : <div className="[&>div]:my-0 [&>div]:rounded-none"><CodeBlock code={code} lang={lang} /></div>}
      {open && (
        <TableDialog title={label} closeLabel="Fermer" returnFocus={opener.current} onClose={() => setOpen(false)}>
          {mode === "preview" ? expanded ?? children : <CodeBlock code={code} lang={lang} />}
        </TableDialog>
      )}
    </div>
  );
}

// ---------- chart ----------

type ChartSpec = {
  type: "bar" | "line" | "area" | "pie";
  title?: string;
  labels: string[];
  series: { name: string; data: number[] }[];
  unit?: string;
};

export function parseChartSpec(code: string): ChartSpec | null {
  let raw: unknown;
  try { raw = JSON.parse(code); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const spec = raw as Record<string, unknown>;
  const type = typeof spec.type === "string" && ["bar", "line", "area", "pie"].includes(spec.type) ? spec.type as ChartSpec["type"] : "bar";
  const labels = Array.isArray(spec.labels) ? spec.labels.map((label) => String(label)).slice(0, 60) : [];
  let series: ChartSpec["series"] = [];
  if (Array.isArray(spec.series)) {
    series = spec.series.flatMap((entry, index) => {
      if (!entry || typeof entry !== "object") return [];
      const item = entry as Record<string, unknown>;
      if (!Array.isArray(item.data)) return [];
      const data = item.data.slice(0, labels.length || 60).map((value) => (typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0));
      return [{ name: typeof item.name === "string" ? item.name : `Série ${index + 1}`, data }];
    }).slice(0, 8);
  } else if (Array.isArray(spec.data)) {
    series = [{ name: typeof spec.title === "string" ? spec.title : "Valeurs", data: spec.data.slice(0, 60).map((value) => Number(value) || 0) }];
  }
  if (!series.length) return null;
  const length = Math.max(...series.map((entry) => entry.data.length));
  if (!length) return null;
  const filled = labels.length ? labels : Array.from({ length }, (_, index) => String(index + 1));
  return { type, labels: filled, series, title: typeof spec.title === "string" ? spec.title : undefined, unit: typeof spec.unit === "string" ? spec.unit : undefined };
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= value) ?? 10;
  return step * power;
}

const short = (value: number) => Math.abs(value) >= 1e6 ? `${+(value / 1e6).toFixed(1)}M` : Math.abs(value) >= 1e3 ? `${+(value / 1e3).toFixed(1)}k` : `${+value.toFixed(2)}`;

function ChartSvg({ spec, height = 220 }: { spec: ChartSpec; height?: number }) {
  const width = 560;
  if (spec.type === "pie") {
    const values = spec.series[0]!.data.map((value) => Math.max(0, value));
    const total = values.reduce((sum, value) => sum + value, 0) || 1;
    let angle = -Math.PI / 2;
    const r = height / 2 - 12, cx = height / 2 + 8, cy = height / 2;
    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" role="img" aria-label={spec.title ?? "Graphique"}>
        {values.map((value, index) => {
          const sweep = (value / total) * Math.PI * 2;
          const start = angle; angle += sweep;
          if (value === total) return <circle key={index} cx={cx} cy={cy} r={r} fill={PALETTE[index % PALETTE.length]} />;
          const large = sweep > Math.PI ? 1 : 0;
          const d = `M${cx},${cy} L${cx + r * Math.cos(start)},${cy + r * Math.sin(start)} A${r},${r} 0 ${large} 1 ${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)} Z`;
          return <path key={index} d={d} fill={PALETTE[index % PALETTE.length]} stroke="var(--color-surface, #fff)" strokeWidth={1.5}><title>{`${spec.labels[index]} : ${value}${spec.unit ?? ""}`}</title></path>;
        })}
        {spec.labels.slice(0, 10).map((label, index) => (
          <g key={label + index} transform={`translate(${height + 40}, ${24 + index * 20})`}>
            <rect width={10} height={10} rx={2} fill={PALETTE[index % PALETTE.length]} />
            <text x={16} y={9} fontSize={12} fill="currentColor">{`${label} · ${Math.round(((values[index] ?? 0) / total) * 100)} %`}</text>
          </g>
        ))}
      </svg>
    );
  }
  const left = 40, bottom = 26, top = 10, right = 8;
  const plotW = width - left - right, plotH = height - top - bottom;
  const all = spec.series.flatMap((entry) => entry.data);
  const min = Math.min(0, ...all);
  const max = niceMax(Math.max(...all, 0));
  const span = max - min || 1;
  const y = (value: number) => top + plotH - ((value - min) / span) * plotH;
  const n = spec.labels.length;
  const slot = plotW / Math.max(1, n);
  const x = (index: number) => left + slot * index + slot / 2;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((share) => min + span * share);
  const every = Math.max(1, Math.ceil(n / 10));
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" role="img" aria-label={spec.title ?? "Graphique"}>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="currentColor" strokeOpacity={0.08} />
          <text x={left - 6} y={y(tick) + 4} fontSize={10.5} textAnchor="end" fill="currentColor" fillOpacity={0.55}>{short(tick)}</text>
        </g>
      ))}
      {spec.labels.map((label, index) => index % every === 0 && (
        <text key={index} x={x(index)} y={height - 8} fontSize={10.5} textAnchor="middle" fill="currentColor" fillOpacity={0.6}>{label.length > 10 ? `${label.slice(0, 9)}…` : label}</text>
      ))}
      {spec.type === "bar" ? spec.series.map((entry, s) => {
        const bw = Math.max(2, (slot * 0.72) / spec.series.length);
        return entry.data.map((value, index) => {
          const bx = x(index) - (bw * spec.series.length) / 2 + s * bw;
          const y0 = y(Math.max(0, min)), y1 = y(value);
          return <rect key={`${s}-${index}`} x={bx} y={Math.min(y0, y1)} width={bw - 1} height={Math.max(1, Math.abs(y1 - y0))} rx={2} fill={PALETTE[s % PALETTE.length]}>
            <title>{`${entry.name}, ${spec.labels[index]} : ${value}${spec.unit ?? ""}`}</title>
          </rect>;
        });
      }) : spec.series.map((entry, s) => {
        const points = entry.data.map((value, index) => `${x(index)},${y(value)}`).join(" ");
        const color = PALETTE[s % PALETTE.length];
        return <g key={s}>
          {spec.type === "area" && <polygon points={`${x(0)},${y(Math.max(0, min))} ${points} ${x(entry.data.length - 1)},${y(Math.max(0, min))}`} fill={color} fillOpacity={0.14} />}
          <polyline points={points} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {entry.data.length <= 24 && entry.data.map((value, index) => <circle key={index} cx={x(index)} cy={y(value)} r={2.6} fill={color}><title>{`${entry.name}, ${spec.labels[index]} : ${value}${spec.unit ?? ""}`}</title></circle>)}
        </g>;
      })}
    </svg>
  );
}

function ChartBody({ spec, height }: { spec: ChartSpec; height?: number }) {
  return (
    <div className="px-3 pb-2 pt-2 text-ink">
      <ChartSvg spec={spec} height={height} />
      {spec.type !== "pie" && spec.series.length > 1 && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ink-secondary">
          {spec.series.map((entry, index) => (
            <span key={entry.name + index} className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm" style={{ background: PALETTE[index % PALETTE.length] }} />{entry.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- diff ----------

type DiffLine = { kind: "add" | "del" | "ctx" | "hunk" | "file"; text: string; oldNo?: number; newNo?: number };

export function parseDiff(code: string): { lines: DiffLine[]; added: number; removed: number; files: string[] } {
  const lines: DiffLine[] = [];
  let oldNo = 0, newNo = 0, added = 0, removed = 0;
  const files: string[] = [];
  for (const line of code.split("\n").slice(0, 4000)) {
    if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("new file") || line.startsWith("deleted file")) {
      continue;
    }
    if (line.startsWith("+++ ")) {
      const name = line.slice(4).replace(/^b\//, "").trim();
      if (name && name !== "/dev/null") { files.push(name); lines.push({ kind: "file", text: name }); }
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hunk) { oldNo = Number(hunk[1]); newNo = Number(hunk[2]); lines.push({ kind: "hunk", text: line }); continue; }
    if (line.startsWith("+")) { added += 1; lines.push({ kind: "add", text: line.slice(1), newNo: newNo++ || undefined }); continue; }
    if (line.startsWith("-")) { removed += 1; lines.push({ kind: "del", text: line.slice(1), oldNo: oldNo++ || undefined }); continue; }
    lines.push({ kind: "ctx", text: line.startsWith(" ") ? line.slice(1) : line, oldNo: oldNo ? oldNo++ : undefined, newNo: newNo ? newNo++ : undefined });
  }
  return { lines, added, removed, files };
}

function DiffBody({ diff, tall }: { diff: ReturnType<typeof parseDiff>; tall?: boolean }) {
  return (
    <div className={cn("overflow-auto font-mono text-[13px] leading-[19px]", tall ? "max-h-[72dvh]" : "max-h-[420px]")}>
      <table className="w-full border-collapse">
        <tbody>
          {diff.lines.map((line, index) => line.kind === "file" ? (
            <tr key={index}><td colSpan={3} className="bg-ink/[0.04] px-3 py-1 font-sans text-[12px] font-medium text-ink">{line.text}</td></tr>
          ) : line.kind === "hunk" ? (
            <tr key={index}><td colSpan={3} className="bg-[#4f7cff]/[0.07] px-3 py-0.5 text-ink-tertiary">{line.text}</td></tr>
          ) : (
            <tr key={index} className={line.kind === "add" ? "bg-[#27ae60]/[0.12]" : line.kind === "del" ? "bg-[#eb5757]/[0.12]" : undefined}>
              <td className="w-10 select-none px-1.5 text-end text-ink-tertiary">{line.oldNo ?? ""}</td>
              <td className="w-10 select-none px-1.5 text-end text-ink-tertiary">{line.newNo ?? ""}</td>
              <td className="whitespace-pre px-2 text-ink">
                <span className={cn("me-2 select-none", line.kind === "add" ? "text-[#27ae60]" : line.kind === "del" ? "text-[#eb5757]" : "text-transparent")}>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
                {line.text}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- pull request ----------

type PrSpec = { title: string; number?: number; repo?: string; url?: string; state: "open" | "merged" | "closed" | "draft"; additions?: number; deletions?: number; files?: number; branch?: string; author?: string };

export function parsePr(code: string): PrSpec | null {
  let raw: unknown;
  try { raw = JSON.parse(code); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const pr = raw as Record<string, unknown>;
  if (typeof pr.title !== "string" || !pr.title.trim()) return null;
  const state = typeof pr.state === "string" && ["open", "merged", "closed", "draft"].includes(pr.state.toLowerCase()) ? pr.state.toLowerCase() as PrSpec["state"] : "open";
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : undefined);
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const url = text(pr.url);
  return {
    title: pr.title.trim(), state, number: num(pr.number), repo: text(pr.repo), url: url && /^https:\/\//i.test(url) ? url : undefined,
    additions: num(pr.additions), deletions: num(pr.deletions), files: num(pr.files), branch: text(pr.branch), author: text(pr.author),
  };
}

const PR_STATE: Record<PrSpec["state"], { label: string; color: string }> = {
  open: { label: "Ouverte", color: "#27ae60" },
  draft: { label: "Brouillon", color: "#8a8f98" },
  merged: { label: "Fusionnée", color: "#9b51e0" },
  closed: { label: "Fermée", color: "#eb5757" },
};

function PrCard({ pr }: { pr: PrSpec }) {
  const state = PR_STATE[pr.state];
  const body = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${state.color}1f`, color: state.color }}>
        <Icon name="github" size={16} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[14px] font-medium text-ink">{pr.title}{pr.number !== undefined && <span className="font-normal text-ink-tertiary"> #{pr.number}</span>}</span>
        <span className="flex flex-wrap items-center gap-x-2 text-[12px] text-ink-secondary">
          <span className="rounded-full px-1.5 py-px text-[11px] font-medium" style={{ background: `${state.color}1f`, color: state.color }}>{state.label}</span>
          {pr.repo && <span className="truncate">{pr.repo}</span>}
          {pr.branch && <span className="truncate font-mono text-[12px]">{pr.branch}</span>}
          {pr.author && <span className="truncate">@{pr.author}</span>}
        </span>
      </span>
      {(pr.additions !== undefined || pr.deletions !== undefined) && (
        <span className="shrink-0 text-end font-mono text-[12px] leading-4">
          {pr.additions !== undefined && <span className="block text-[#27ae60]">+{pr.additions}</span>}
          {pr.deletions !== undefined && <span className="block text-[#eb5757]">−{pr.deletions}</span>}
          {pr.files !== undefined && <span className="block font-sans text-[11px] text-ink-tertiary">{pr.files} fichier{pr.files > 1 ? "s" : ""}</span>}
        </span>
      )}
    </>
  );
  const cls = "my-2.5 flex items-center gap-3 rounded-xl border border-ink/[0.08] bg-ink/[0.02] px-3 py-2.5";
  return pr.url
    ? <a data-message-preview="pr" href={pr.url} target="_blank" rel="noreferrer" className={cn(cls, "no-underline transition-colors hover:bg-ink/[0.04]")}>{body}</a>
    : <div data-message-preview="pr" className={cls}>{body}</div>;
}

// ---------- entry ----------

const looksLikePage = (code: string) => /^\s*(<!doctype html|<html[\s>]|<body[\s>]|<svg[\s>])/i.test(code);

export function MessagePreview({ lang, code, meta }: { lang: string; code: string; meta?: string }) {
  const kind = lang === "patch" ? "diff" : lang === "tsv" ? "csv" : lang;
  const delimiter = lang === "tsv" ? "\t" : ",";
  const chart = useMemo(() => (kind === "chart" ? parseChartSpec(code) : null), [kind, code]);
  const pr = useMemo(() => (kind === "pr" ? parsePr(code) : null), [kind, code]);
  const diff = useMemo(() => (kind === "diff" ? parseDiff(code) : null), [kind, code]);
  const table = useMemo(() => {
    if (kind !== "csv") return null;
    try {
      const parsed = parseTableFile(code, delimiter);
      return parsed.headers.length ? parsed : null;
    } catch {
      return null;
    }
  }, [kind, code, delimiter]);

  if (kind === "chart") {
    if (!chart) return <CodeBlock code={code} lang="json" />;
    return (
      <PreviewFrame label={chart.title ?? "Graphique"} icon="chart-bars" code={code} lang="json" expanded={<ChartBody spec={chart} height={380} />}>
        <ChartBody spec={chart} />
      </PreviewFrame>
    );
  }
  if (kind === "pr") return pr ? <PrCard pr={pr} /> : <CodeBlock code={code} lang="json" />;
  if (kind === "diff") {
    if (!diff || (!diff.added && !diff.removed)) return <CodeBlock code={code} lang="diff" />;
    const label = `${diff.files.length === 1 ? diff.files[0] : diff.files.length > 1 ? `${diff.files.length} fichiers` : "Modifications"}  +${diff.added} −${diff.removed}`;
    return (
      <PreviewFrame label={label} icon="code" code={code} lang="diff" expanded={<DiffBody diff={diff} tall />}>
        <DiffBody diff={diff} />
      </PreviewFrame>
    );
  }
  if (kind === "csv") {
    if (!table) return <CodeBlock code={code} lang={lang} />;
    const rows = table.rows.slice(0, 2000);
    return (
      <RichTable
        name="Tableau"
        columns={table.headers.map((text) => ({ text }))}
        rows={rows.map((row) => table.headers.map((_, index) => ({ text: row[index] ?? "" })))}
      />
    );
  }
  if (kind === "html") {
    const page = looksLikePage(code) || /\bpreview\b/i.test(meta ?? "");
    const frame = (height: string) => (
      <iframe sandbox="" referrerPolicy="no-referrer" srcDoc={htmlPreviewDocument(code)} title="Aperçu HTML" className="block w-full border-0 bg-white" style={{ height }} />
    );
    return (
      <PreviewFrame label="Page HTML" icon="globe" code={code} lang="html" initial={page ? "preview" : "code"} expanded={frame("72dvh")}>
        {frame("320px")}
      </PreviewFrame>
    );
  }
  return <CodeBlock code={code} lang={lang} />;
}
