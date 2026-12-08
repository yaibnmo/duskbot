import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, FolderOpen, Maximize2, Minimize2, X, ZoomIn, ZoomOut } from "../icons";
import { FileGlyph, fileGone, requestMessageFile, useLocalFileSave, type MessageAttachmentContext } from "./AttachmentPreview";
import {
  DocxFileContent, filePreviewKind, HtmlFileContent, PreviewLoading, PreviewTrouble, SaveIconButton, TextFileContent,
  useFileText, type FilePreviewKind, type PreviewError,
} from "./HtmlFilePreview";
import { PdfFileContent } from "./PdfFilePreview";
import { TableFileContent } from "./TableFilePreview";
import { RichTable } from "./RichTable";
import { sidePanelCls } from "./bot-panel/side-panel";
import { PanelResizeEdge } from "./bot-panel/PanelResizeEdge";
import { closeSideFile, registerSideFileHost, useSideFile, type SideFile } from "@/lib/side-file";
import { panelWide, setPanelWide } from "@/lib/panel-wide";
import { tableDelimiter } from "@/lib/table-data";
import { readXlsx, type XlsxSheet } from "@/lib/xlsx-table";
import { cn } from "@/lib/cn";

const CodeBlock = lazy(() => import("./CodeBlock").then((module) => ({ default: module.CodeBlock })));

/** perso: the side viewer's own preview limit for media (the server caps any message file at 25 MB anyway). */
export const MEDIA_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

const ICON_BUTTON = "flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-40";

const EXT_LANG: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cc: "cpp", cs: "csharp", php: "php", lua: "lua", sql: "sql",
  sh: "bash", bash: "bash", zsh: "bash", fish: "fish", ps1: "powershell", css: "css", scss: "scss", sass: "sass", less: "less",
  dart: "dart", r: "r", graphql: "graphql", gql: "graphql", proto: "proto", diff: "diff", patch: "diff", xml: "xml",
  toml: "toml", json: "json", yaml: "yaml", yml: "yaml", dockerfile: "dockerfile", makefile: "makefile", vue: "html", svelte: "html",
};

/** The highlighter's language for a file, by its extension; "" reads as plain text. */
export function codeLanguageFor(name: string): string {
  const ext = name.split(".").at(-1)?.toLowerCase() ?? "";
  return EXT_LANG[ext] ?? "";
}

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", avif: "image/avif", ico: "image/x-icon",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac",
};

/** The type the blob is labelled with, from the extension: the server sends SVG as plain bytes on purpose, so it can
 * only ever be drawn here through an <img>, where its scripts never run. */
export function mediaTypeFor(name: string): string {
  return IMAGE_TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

/** The file's bytes as a blob: URL, revoked as soon as the preview closes or moves to another file (8 GB Mac). */
function useMessageBlobUrl(path: string, name: string, message: MessageAttachmentContext) {
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<PreviewError | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let made: string | null = null;
    setUrl(null);
    setError(null);
    void (async () => {
      try {
        const response = await requestMessageFile(path, message, controller.signal);
        if (Number(response.headers.get("content-length")) > MEDIA_PREVIEW_MAX_BYTES) { await response.body?.cancel(); throw new Error("size"); }
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > MEDIA_PREVIEW_MAX_BYTES) throw new Error("size");
        if (controller.signal.aborted) return;
        made = URL.createObjectURL(new Blob([bytes], { type: mediaTypeFor(name) }));
        setUrl(made);
      } catch (reason) {
        if (!controller.signal.aborted) setError(fileGone(reason) ? "gone" : (reason as Error)?.message === "size" ? "size" : "load");
      }
    })();
    return () => { controller.abort(); if (made) URL.revokeObjectURL(made); };
  }, [path, name, message.threadId, message.messageId, attempt]);
  return { url, error, reload: () => setAttempt((n) => n + 1) };
}

type Zoom = "fit" | number;

function ImageView({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const { url, error, reload } = useMessageBlobUrl(path, name, message);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  if (error) return <PreviewTrouble error={error} page={false} reload={reload} />;
  if (!url) return <PreviewLoading page={false} />;
  const scale = zoom === "fit" ? 1 : zoom;
  const step = (by: number) => setZoom(Math.min(8, Math.max(0.1, Math.round((scale * by) * 100) / 100)));
  return <div className="flex min-h-0 flex-1 flex-col gap-2">
    <div className="flex items-center justify-end gap-1">
      <span className="me-auto text-[12px] tabular-nums text-ink-secondary">{zoom === "fit" ? "Ajusté" : `${Math.round(scale * 100)} %`}</span>
      <button type="button" className={ICON_BUTTON} aria-label="Dézoomer" title="Dézoomer" onClick={() => step(1 / 1.25)}><ZoomOut size={15} /></button>
      <button type="button" className={ICON_BUTTON} aria-label="Zoomer" title="Zoomer" onClick={() => step(1.25)}><ZoomIn size={15} /></button>
      <button type="button" className={ICON_BUTTON} aria-pressed={zoom !== "fit"} aria-label={zoom === "fit" ? "Taille réelle" : "Ajuster"} title={zoom === "fit" ? "Taille réelle" : "Ajuster"}
        onClick={() => setZoom(zoom === "fit" ? 1 : "fit")}>{zoom === "fit" ? <Maximize2 size={15} /> : <Minimize2 size={15} />}</button>
    </div>
    <div data-side-file="image" className="min-h-0 flex-1 overflow-auto rounded-lg bg-[repeating-conic-gradient(rgb(0_0_0/0.05)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px]"
      onDoubleClick={() => setZoom(zoom === "fit" ? 1 : "fit")}>
      <img src={url} alt={name} draggable={false} decoding="async"
        onLoad={(event) => setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
        className={cn("block select-none", zoom === "fit" ? "m-auto max-h-full max-w-full object-contain" : "max-w-none")}
        style={zoom === "fit" || !natural ? undefined : { width: natural.w * scale, height: natural.h * scale }} />
    </div>
  </div>;
}

function MediaView({ path, name, message, video }: { path: string; name: string; message: MessageAttachmentContext; video: boolean }) {
  const { url, error, reload } = useMessageBlobUrl(path, name, message);
  const player = useRef<HTMLMediaElement | null>(null);
  // a closed or swapped player lets go of its decoder and buffer at once, not when the page is collected
  useEffect(() => () => {
    const el = player.current;
    if (!el) return;
    el.pause();
    el.removeAttribute("src");
    el.load();
  }, [url]);
  if (error) return <PreviewTrouble error={error} page={false} reload={reload} />;
  if (!url) return <PreviewLoading page={false} />;
  return video
    ? <video ref={(el) => { player.current = el; }} data-side-file="video" src={url} controls playsInline preload="metadata" className="max-h-full w-full rounded-lg bg-black" />
    : <div data-side-file="audio" className="flex flex-col items-center gap-4 rounded-lg bg-inset px-4 py-8">
      <FileGlyph name={name} />
      <audio ref={(el) => { player.current = el; }} src={url} controls preload="metadata" className="w-full" />
    </div>;
}

function CodeView({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const { source, error, reload } = useFileText(path, message);
  if (error) return <PreviewTrouble error={error} page={false} reload={reload} />;
  if (source === null) return <PreviewLoading page={false} />;
  return <div data-side-file="code" data-selectable="" className="min-w-0">
    <Suspense fallback={<PreviewLoading page={false} />}><CodeBlock code={source} lang={codeLanguageFor(name)} /></Suspense>
  </div>;
}

function XlsxView({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const [attempt, setAttempt] = useState(0);
  const [sheets, setSheets] = useState<XlsxSheet[] | null>(null);
  const [error, setError] = useState<PreviewError | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSheets(null);
    setError(null);
    setAt(0);
    void (async () => {
      try {
        const response = await requestMessageFile(path, message, controller.signal);
        if (Number(response.headers.get("content-length")) > MEDIA_PREVIEW_MAX_BYTES) { await response.body?.cancel(); throw new Error("size"); }
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > MEDIA_PREVIEW_MAX_BYTES) throw new Error("size");
        const next = await readXlsx(bytes);
        if (!controller.signal.aborted) setSheets(next);
      } catch (reason) {
        if (!controller.signal.aborted) setError(fileGone(reason) ? "gone" : (reason as Error)?.message === "size" ? "size" : "load");
      }
    })();
    return () => controller.abort();
  }, [path, message.threadId, message.messageId, attempt]);
  const sheet = sheets?.[at];
  const data = useMemo(() => {
    if (!sheet) return null;
    const width = Math.max(1, ...sheet.rows.map((row) => row.length));
    const pad = (row: string[]) => Array.from({ length: width }, (_, i) => ({ text: row[i] ?? "" }));
    const [head = [], ...body] = sheet.rows;
    return { columns: pad(head), rows: body.map(pad) };
  }, [sheet]);
  if (error) return <PreviewTrouble error={error} page={false} reload={() => setAttempt(attempt + 1)} />;
  if (!sheets || !data) return <PreviewLoading page={false} />;
  return <div data-side-file="xlsx" data-selectable="" className="flex flex-col gap-2">
    {sheets.length > 1 && <div role="tablist" className="flex flex-wrap gap-1">
      {sheets.map((one, index) => <button key={index} type="button" role="tab" aria-selected={index === at} onClick={() => setAt(index)}
        className={cn("rounded-full px-3 py-1 text-[12px]", index === at ? "bg-ink text-app" : "bg-ink/[0.06] text-ink-secondary hover:text-ink")}>{one.name}</button>)}
    </div>}
    {sheet?.truncated && <p className="text-[12px] text-ink-secondary">Aperçu limité aux 2000 premières lignes et 60 colonnes.</p>}
    <RichTable {...data} name={sheet?.name ?? name} expanded />
  </div>;
}

function SideFileBody({ file, kind }: { file: SideFile; kind: FilePreviewKind | null }) {
  const { path, name, message } = file;
  switch (kind) {
    case "image": return <ImageView path={path} name={name} message={message} />;
    case "video": return <MediaView path={path} name={name} message={message} video />;
    case "audio": return <MediaView path={path} name={name} message={message} video={false} />;
    case "pdf": return <PdfFileContent path={path} message={message} />;
    case "markdown": return <TextFileContent path={path} name={name} message={message} markdown />;
    case "text":
    case "code": return <CodeView path={path} name={name} message={message} />;
    case "table": return <TableFileContent path={path} name={name} message={message} delimiter={tableDelimiter(name) ?? tableDelimiter(path) ?? ","} />;
    case "html": return <HtmlFileContent path={path} name={name} message={message} />;
    case "docx": return <DocxFileContent path={path} name={name} message={message} />;
    case "xlsx": return <XlsxView path={path} name={name} message={message} />;
    default: return <div className="p-8 text-center text-sm text-ink-secondary">Pas d'aperçu pour ce type de fichier. Ouvre-le avec l'app par défaut ou affiche-le dans le Finder.</div>;
  }
}

/** Where the file is on this Mac: asked of the server only when Open or Show in Finder is pressed. */
async function locate(file: SideFile): Promise<string | null> {
  const response = await fetch(`/api/threads/${encodeURIComponent(file.message.threadId)}/messages/${encodeURIComponent(file.message.messageId)}/file`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: file.path, locate: true }),
  });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null) as { path?: unknown } | null;
  return typeof body?.path === "string" ? body.path : null;
}

function desktopBridge() {
  const desktop = typeof window === "undefined" ? undefined : window.duskDesktop;
  return desktop?.remoteClient?.active ? undefined : desktop;
}

function SideFileHeader({ file, onClose }: { file: SideFile; onClose: () => void }) {
  const save = useLocalFileSave(file.path, file.name, file.message);
  const [problem, setProblem] = useState("");
  const desktop = desktopBridge();
  useEffect(() => setProblem(""), [file]);
  const act = async (how: "open" | "reveal") => {
    setProblem("");
    const where = await locate(file).catch(() => null);
    if (!where) return setProblem("Fichier introuvable sur ce Mac.");
    const result = how === "open" ? await desktop?.openFileInDefaultApp?.(where) : await desktop?.revealInFolder?.(where);
    if (result === "missing") setProblem("Le fichier n'existe plus.");
    else if (result === "refused") setProblem("Ce type de fichier ne s'ouvre pas d'ici.");
    else if (result !== "opened" && result !== "shown") setProblem("Impossible de l'ouvrir.");
  };
  const dot = file.name.lastIndexOf(".");
  return <div className="flex shrink-0 flex-col gap-1 px-3 pb-2 pt-3">
    <div className="flex min-w-0 items-center gap-2">
      <span className="scale-75"><FileGlyph name={file.name} /></span>
      <span className="flex min-w-0 flex-1 text-[14px] font-medium text-ink" title={file.name}>
        <span className="min-w-0 truncate">{dot > 0 ? file.name.slice(0, dot) : file.name}</span>
        {dot > 0 && <span className="shrink-0">{file.name.slice(dot)}</span>}
      </span>
      {desktop?.openFileInDefaultApp && <button type="button" className={ICON_BUTTON} aria-label="Ouvrir dans l'app par défaut" title="Ouvrir dans l'app par défaut" onClick={() => void act("open")}><ExternalLink size={15} /></button>}
      {desktop?.revealInFolder && <button type="button" className={ICON_BUTTON} aria-label="Afficher dans le Finder" title="Afficher dans le Finder" onClick={() => void act("reveal")}><FolderOpen size={15} /></button>}
      <SaveIconButton name={file.name} save={save} retryable={save.state === "failed" && !save.outsideWorkspace} />
      <button type="button" className={ICON_BUTTON} aria-label="Fermer l'aperçu" title="Fermer l'aperçu" onClick={onClose}><X size={16} /></button>
    </div>
    {(problem || save.state === "failed") && <p role="alert" className="text-[12px] text-danger">{problem || save.reason}</p>}
  </div>;
}

/** perso: the file viewer docked on the right, in the bot panel's column. Its preview is keyed by the file, so moving to
 * another file or closing unmounts the old one and frees what it held. */
export function SideFileViewer({ file }: { file: SideFile }) {
  const kind = filePreviewKind(file.name) ?? filePreviewKind(file.path);
  const panel = useRef<HTMLElement>(null);
  // a file wants more room than the bot panel's 320px: widen while it shows, and give the width back after
  useEffect(() => {
    const wasWide = panelWide();
    if (!wasWide) setPanelWide(true);
    return () => { if (!wasWide) setPanelWide(false); };
  }, []);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [file]);
  return (
    <aside ref={panel} tabIndex={-1} data-side-file-viewer="" aria-label={`Aperçu de ${file.name}`} className={sidePanelCls(false)}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); closeSideFile(); } }}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <PanelResizeEdge />
        <SideFileHeader file={file} onClose={closeSideFile} />
        <div className="flex min-h-0 flex-1 flex-col overflow-auto px-3 pb-3 [&_.max-h-\[72dvh\]]:max-h-none [&_iframe]:h-[calc(100dvh-170px)]">
          <SideFileBody key={`${file.message.threadId}:${file.message.messageId}:${file.path}`} file={file} kind={kind} />
        </div>
      </div>
    </aside>
  );
}

/** Mounted once by the app: says files may open on the side, and closes the viewer when the conversation changes. */
export function useSideFileHost(conversation: string | null): SideFile | null {
  const file = useSideFile();
  useLayoutEffect(() => registerSideFileHost(), []);
  const seen = useRef(conversation);
  useEffect(() => {
    if (seen.current !== conversation) closeSideFile();
    seen.current = conversation;
  }, [conversation]);
  useEffect(() => () => closeSideFile(), []);
  return file;
}
