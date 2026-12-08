import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Check, Code2, Download, ExternalLink, Eye, LoaderCircle, RotateCcw } from "../icons";
import { fileGone, requestMessageFile, useLocalFileSave, type MessageAttachmentContext } from "./AttachmentPreview";
import { TableDialog } from "./RichTable";
import { PdfFileContent } from "./PdfFilePreview";
import { readTableResponse, TableFileContent } from "./TableFilePreview";
import { tableDelimiter } from "@/lib/table-data";
import { readDocx, type DocxBlock } from "@/lib/docx-text";
import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import { openSideFile, useSideFileHosted } from "@/lib/side-file";

export const HTML_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

/** Security: the frame may draw what the file carries inline, and fetch nothing at all. */
export const HTML_PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:";

export function isHtmlFile(name: string): boolean {
  return /\.html?$/i.test(name);
}

export type FilePreviewKind = "html" | "markdown" | "text" | "code" | "pdf" | "table" | "docx" | "xlsx" | "image" | "video" | "audio";

/** perso: kinds the side viewer adds (media, code, spreadsheets); the dialog only knows the original ones. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
export const VIDEO_FILE = /\.(mp4|m4v|webm|mov)$/i;
export const AUDIO_FILE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
export const CODE_FILE = /\.(js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cc|cs|php|lua|sql|sh|bash|zsh|fish|ps1|css|scss|sass|less|dart|r|graphql|gql|proto|diff|patch|xml|toml|ini|conf|dockerfile|makefile|vue|svelte)$/i;

/** A file a bot sends that opens in a preview first, where it can still be saved; any other file saves at once. */
export function filePreviewKind(name: string): FilePreviewKind | null {
  if (isHtmlFile(name)) return "html";
  if (/\.(md|markdown)$/i.test(name)) return "markdown";
  if (/\.(txt|log|json|ya?ml)$/i.test(name)) return "text";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.docx$/i.test(name)) return "docx";
  if (tableDelimiter(name)) return "table";
  if (/\.xlsx$/i.test(name)) return "xlsx";
  if (IMAGE_FILE.test(name)) return "image";
  if (VIDEO_FILE.test(name)) return "video";
  if (AUDIO_FILE.test(name)) return "audio";
  if (CODE_FILE.test(name)) return "code";
  return null;
}

const ChatMarkdown = lazy(() => import("./ChatMarkdown").then((module) => ({ default: module.ChatMarkdown })));

/** Security: `<base target="_blank">` turns every link into a popup, which the empty sandbox blocks, so the frame never navigates. */
export function htmlPreviewDocument(source: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}"><base target="_blank">${source}`;
}

/** The desktop app opens a copy of the page in this computer's default browser. Security: never on the web or in the
 * Cloud app, where a page would have to run on the app's own origin, nor while the window shows another computer. */
export function htmlBrowserBridge(): ((source: string, name: string) => Promise<unknown>) | undefined {
  const duskDesktop = typeof window === "undefined" ? undefined : window.duskDesktop;
  return duskDesktop?.remoteClient?.active ? undefined : duskDesktop?.openHtmlInBrowser;
}

const DIALOG_KINDS = new Set<FilePreviewKind>(["html", "markdown", "text", "pdf", "table", "docx"]);

/** The preview dialog for a page, Markdown or plain text file in a message, opened by the eye button or by the file's name. */
export function useFilePreview(path: string, name: string, message?: MessageAttachmentContext) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const kind = message === undefined ? null : filePreviewKind(name) ?? filePreviewKind(path);
  const key = message ? `${message.threadId}:${message.messageId}:${path}` : path;
  const hosted = useSideFileHosted();
  return {
    opens: kind !== null && (hosted || DIALOG_KINDS.has(kind)),
    label: t(kind === "html" ? "html.preview" : kind === "table" ? "table.preview" : "filePreview.open", { name }),
    show: (event: { currentTarget: HTMLElement }) => {
      // perso: in the app window a file opens in the right-hand side viewer, beside the chat
      if (kind && message && hosted) return openSideFile({ path, name, message });
      opener.current = event.currentTarget;
      setOpen(true);
    },
    dialog: kind && open && message && DIALOG_KINDS.has(kind)
      ? <TableDialog title={name} closeLabel={t(kind === "table" ? "table.close" : "filePreview.close")} returnFocus={opener.current} onClose={() => setOpen(false)}>
        {kind === "html"
          ? <HtmlFileContent key={key} path={path} name={name} message={message} />
          : kind === "pdf" ? <PdfFileContent key={key} path={path} message={message} />
          : kind === "docx" ? <DocxFileContent key={key} path={path} name={name} message={message} />
          : kind === "table" ? <TableFileContent key={key} path={path} name={name} message={message} delimiter={tableDelimiter(name) ?? tableDelimiter(path) ?? ","} />
          : <TextFileContent key={key} path={path} name={name} message={message} markdown={kind === "markdown"} />}
      </TableDialog>
      : null,
  };
}

export function HtmlFileButton({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const preview = useFilePreview(path, name, message);
  return <>
    <button type="button" className="table-action" title={t("html.preview", { name })} aria-label={t("html.preview", { name })} onClick={preview.show}><Eye size={14} /></button>
    {preview.dialog}
  </>;
}

/** A file chip's name button: a file that opens in a preview opens it, any other file's name saves it. */
export function chipNameAction(preview: ReturnType<typeof useFilePreview>, save: ReturnType<typeof useLocalFileSave>, name: string, retryable: boolean) {
  if (preview.opens) return { onClick: preview.show, disabled: false, "aria-label": preview.label };
  return { onClick: () => void save.save(), disabled: save.state === "saving", "aria-label": retryable ? t("attach.retrySaveAria", { name }) : t("attach.saveAria", { name }) };
}

/** Saves a file whose name opens its preview instead. */
export function SaveIconButton({ name, save, retryable }: { name: string; save: ReturnType<typeof useLocalFileSave>; retryable: boolean }) {
  const label = retryable ? t("attach.retrySaveAria", { name }) : t("attach.saveAria", { name });
  return (
    <button type="button" className="table-action" aria-label={label} title={label} disabled={save.state === "saving"} onClick={() => void save.save()}>
      {save.state === "saving" ? (
        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
      ) : save.state === "saved" ? (
        <Check size={14} className="text-success" aria-hidden="true" />
      ) : retryable ? (
        <RotateCcw size={14} className="text-danger" aria-hidden="true" />
      ) : (
        <Download size={14} aria-hidden="true" />
      )}
    </button>
  );
}

export function OpenInBrowserButton({ source, name, onError }: { source: string; name: string; onError: (reason: string) => void }) {
  const open = htmlBrowserBridge();
  if (!open) return null;
  const label = t("html.openInBrowser", { name });
  return <button type="button" className="table-action" aria-label={label} title={label} onClick={() => {
    onError("");
    open(source, name).catch((reason: unknown) => onError(friendlyError(reason, t("html.openFailed"))));
  }}><ExternalLink size={14} /></button>;
}

export function useFileText(path: string, message: MessageAttachmentContext) {
  const [attempt, setAttempt] = useState(0);
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<PreviewError | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    setSource(null);
    void (async () => {
      try {
        const response = await requestMessageFile(path, message, controller.signal);
        const text = await readTableResponse(response, controller.signal, HTML_PREVIEW_MAX_BYTES);
        if (!controller.signal.aborted) setSource(text);
      } catch (reason) {
        if (!controller.signal.aborted) setError(fileGone(reason) ? "gone" : reason instanceof Error && reason.message === "size" ? "size" : "load");
      }
    })();
    return () => controller.abort();
  }, [path, message.threadId, message.messageId, attempt]);
  return { source, error, reload: () => setAttempt(attempt + 1) };
}

export type PreviewError = "size" | "load" | "gone";

export function PreviewTrouble({ error, page, reload }: { error: PreviewError; page: boolean; reload: () => void }) {
  const line = error === "gone" ? "attach.gone" : page ? (error === "size" ? "html.tooLarge" : "html.loadFailed") : error === "size" ? "filePreview.tooLarge" : "filePreview.loadFailed";
  return <div className="p-8 text-center text-sm"><p role="alert" className="mb-3 text-ink-secondary">{t(line)}</p>{error !== "gone" && <button type="button" className="rounded-lg border border-transparent px-3 py-2 hover:bg-raised" onClick={reload}>{t("chat.retry")}</button>}</div>;
}

export function PreviewLoading({ page }: { page: boolean }) {
  return <div role="status" className="flex items-center justify-center gap-2 p-12 text-sm text-ink-secondary"><LoaderCircle size={16} className="animate-spin" />{t(page ? "html.loading" : "filePreview.loading")}</div>;
}

const SOURCE_CLASS = "max-h-[72dvh] overflow-auto rounded-lg border border-transparent bg-inset p-3 text-[12px] leading-5 whitespace-pre-wrap break-words text-ink";

export function HtmlFileContent({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const { source, error, reload } = useFileText(path, message);
  const [showSource, setShowSource] = useState(false);
  const [openFailed, setOpenFailed] = useState("");
  const save = useLocalFileSave(path, name, message);
  if (error) return <PreviewTrouble error={error} page reload={reload} />;
  if (source === null) return <PreviewLoading page />;
  return <div className="flex flex-col gap-2">
    <div className="flex items-center justify-end gap-1">
      <button type="button" className="table-action" aria-pressed={showSource} aria-label={t(showSource ? "html.rendered" : "html.source")} title={t(showSource ? "html.rendered" : "html.source")} onClick={() => setShowSource(!showSource)}>{showSource ? <Eye size={14} /> : <Code2 size={14} />}</button>
      <button type="button" className="table-action" aria-label={t("html.reload")} title={t("html.reload")} onClick={reload}><RotateCcw size={14} /></button>
      <OpenInBrowserButton source={source} name={name} onError={setOpenFailed} />
      <button type="button" className="table-action" aria-label={t("attach.saveAria", { name })} title={t("attach.saveAria", { name })} disabled={save.state === "saving"} onClick={() => void save.save()}><Download size={14} /></button>
    </div>
    {save.state === "failed" && <p role="alert" className="text-end text-[12px] text-danger">{save.reason}</p>}
    {openFailed && <p role="alert" className="text-end text-[12px] text-danger">{openFailed}</p>}
    {showSource
      ? <pre data-selectable="" className={SOURCE_CLASS}>{source}</pre>
      : <HtmlPreviewFrame source={source} name={name} />}
  </div>;
}

/** A Markdown file reads as the chat's own Markdown, with its source a press away; any other text file is shown as it is. */
export function TextFileContent({ path, name, message, markdown }: { path: string; name: string; message: MessageAttachmentContext; markdown: boolean }) {
  const { source, error, reload } = useFileText(path, message);
  const [showSource, setShowSource] = useState(false);
  const save = useLocalFileSave(path, name, message);
  if (error) return <div className="flex flex-col gap-2">
    <PreviewTrouble error={error} page={false} reload={reload} />
    {error === "size" && <div className="flex justify-center"><SaveIconButton name={name} save={save} retryable={save.state === "failed" && !save.outsideWorkspace} /></div>}
  </div>;
  if (source === null) return <PreviewLoading page={false} />;
  const formatted = markdown && !showSource;
  return <div className="flex flex-col gap-2">
    <div className="flex items-center justify-end gap-1">
      {markdown && <button type="button" className="table-action" aria-pressed={showSource} aria-label={t(showSource ? "filePreview.formatted" : "html.source")} title={t(showSource ? "filePreview.formatted" : "html.source")} onClick={() => setShowSource(!showSource)}>{showSource ? <Eye size={14} /> : <Code2 size={14} />}</button>}
      <SaveIconButton name={name} save={save} retryable={save.state === "failed" && !save.outsideWorkspace} />
    </div>
    {save.state === "failed" && <p role="alert" className="text-end text-[12px] text-danger">{save.reason}</p>}
    {formatted
      ? <div data-file-preview="markdown" data-selectable="" className="max-h-[72dvh] overflow-auto rounded-lg bg-inset px-4 py-3 text-[15px] leading-6 text-ink">
        <Suspense fallback={<PreviewLoading page={false} />}><ChatMarkdown text={source} /></Suspense>
      </div>
      : <pre data-file-preview="text" data-selectable="" className={`${SOURCE_CLASS} font-mono`}>{source}</pre>}
  </div>;
}

export function HtmlPreviewFrame({ source, name }: { source: string; name: string }) {
  return <iframe sandbox="" referrerPolicy="no-referrer" srcDoc={htmlPreviewDocument(source)} title={t("html.frameTitle", { name })} className="h-[72dvh] w-full rounded-lg border border-transparent bg-white" />;
}

/** A Word file read in place: headings, paragraphs, lists and tables, with the save key beside it. */
export function DocxFileContent({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const [attempt, setAttempt] = useState(0);
  const [blocks, setBlocks] = useState<DocxBlock[] | null>(null);
  const [error, setError] = useState<PreviewError | null>(null);
  const save = useLocalFileSave(path, name, message);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    setBlocks(null);
    void (async () => {
      try {
        const response = await requestMessageFile(path, message, controller.signal);
        const next = await readDocx(await response.arrayBuffer());
        if (!controller.signal.aborted) setBlocks(next);
      } catch (reason) {
        if (!controller.signal.aborted) setError(fileGone(reason) ? "gone" : reason instanceof Error && reason.message === "size" ? "size" : "load");
      }
    })();
    return () => controller.abort();
  }, [path, message.threadId, message.messageId, attempt]);
  if (error) return <PreviewTrouble error={error} page={false} reload={() => setAttempt(attempt + 1)} />;
  if (blocks === null) return <PreviewLoading page={false} />;
  return <div className="flex flex-col gap-2">
    <div className="flex items-center justify-end gap-1">
      <SaveIconButton name={name} save={save} retryable={save.state === "failed" && !save.outsideWorkspace} />
    </div>
    <div data-file-preview="docx" data-selectable="" className="max-h-[72dvh] overflow-auto rounded-lg bg-white px-8 py-6 text-[14px] leading-6 text-[#1f2328]">
      {blocks.length === 0 && <p className="text-[#6b7280]">Document vide.</p>}
      {blocks.map((block, index) => block.kind === "table" ? (
        <table key={index} className="my-3 w-full border-collapse text-[13px]">
          <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} className="whitespace-pre-wrap border border-[#d0d7de] px-2 py-1 align-top">{cell}</td>)}</tr>)}</tbody>
        </table>
      ) : block.kind === "h1" ? <h1 key={index} className="mb-2 mt-4 text-[22px] font-semibold leading-8">{block.text}</h1>
        : block.kind === "h2" ? <h2 key={index} className="mb-1.5 mt-3.5 text-[18px] font-semibold leading-7">{block.text}</h2>
        : block.kind === "h3" ? <h3 key={index} className="mb-1 mt-3 text-[16px] font-semibold">{block.text}</h3>
        : block.kind === "li" ? <p key={index} className="my-0.5 ps-5 whitespace-pre-wrap before:-ms-4 before:me-2 before:content-['•']">{block.text}</p>
        : <p key={index} className="my-2 whitespace-pre-wrap">{block.text}</p>)}
    </div>
  </div>;
}
