// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePreviewKind, useFilePreview } from "./HtmlFilePreview";
import { codeLanguageFor, mediaTypeFor, SideFileViewer } from "./SideFileViewer";
import { closeSideFile, openSideFile, registerSideFileHost, sideFileNow } from "@/lib/side-file";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const message = { threadId: "t", messageId: "m" };
let root: Root | null = null;
let container: HTMLElement;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  closeSideFile();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(node: ReturnType<typeof createElement>) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  return act(async () => root!.render(node));
}

describe("perso side viewer: kinds", () => {
  it.each([
    ["photo.png", "image"], ["Scan.JPEG", "image"], ["logo.svg", "image"], ["anim.gif", "image"], ["pic.webp", "image"],
    ["clip.mp4", "video"], ["rec.mov", "video"], ["talk.webm", "video"],
    ["voice.m4a", "audio"], ["song.mp3", "audio"], ["take.wav", "audio"], ["memo.ogg", "audio"],
    ["main.ts", "code"], ["app.py", "code"], ["style.css", "code"], ["query.sql", "code"],
    ["data.json", "text"], ["notes.txt", "text"], ["README.md", "markdown"], ["page.html", "html"],
    ["report.pdf", "pdf"], ["sheet.csv", "table"], ["export.tsv", "table"], ["brief.docx", "docx"], ["budget.xlsx", "xlsx"],
  ] as const)("%s opens as %s", (name, kind) => expect(filePreviewKind(name)).toBe(kind));

  it("still saves archives and apps at once", () => {
    for (const name of ["archive.zip", "Tool.app", "setup.pkg", "run.command"]) expect(filePreviewKind(name)).toBeNull();
  });

  it("picks the highlighter's language and the blob's type from the extension", () => {
    expect(codeLanguageFor("a.tsx")).toBe("tsx");
    expect(codeLanguageFor("b.py")).toBe("python");
    expect(codeLanguageFor("c.yml")).toBe("yaml");
    expect(codeLanguageFor("notes.txt")).toBe("");
    expect(mediaTypeFor("x.svg")).toBe("image/svg+xml");
    expect(mediaTypeFor("x.MP4")).toBe("video/mp4");
    expect(mediaTypeFor("x.bin")).toBe("application/octet-stream");
  });
});

describe("perso side viewer: opening", () => {
  function Opener({ name }: { name: string }) {
    const preview = useFilePreview(`/w/${name}`, name, message);
    return createElement("button", { type: "button", "data-opens": String(preview.opens), onClick: preview.show }, "open");
  }

  it("opens a file in the side viewer instead of a dialog once the app hosts one", async () => {
    const unregister = registerSideFileHost();
    try {
      await mount(createElement(Opener, { name: "clip.mp4" }));
      const button = container.querySelector("button")!;
      expect(button.dataset.opens).toBe("true");
      await act(async () => button.click());
      expect(sideFileNow()).toEqual({ path: "/w/clip.mp4", name: "clip.mp4", message });
      expect(document.querySelector("[role=dialog]")).toBeNull();
    } finally { unregister(); }
  });

  it("without a host, a video does not claim to open (it saves, as before)", async () => {
    await mount(createElement(Opener, { name: "clip.mp4" }));
    expect(container.querySelector("button")!.dataset.opens).toBe("false");
  });

  it("draws an image from a blob URL and revokes it when the viewer closes", async () => {
    const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-image");
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71]))));
    openSideFile({ path: "/w/photo.png", name: "photo.png", message });
    await mount(createElement(SideFileViewer, { file: sideFileNow()! }));
    await vi.waitFor(() => expect(container.querySelector("[data-side-file=image] img")?.getAttribute("src")).toBe("blob:test-image"));
    expect(created).toHaveBeenCalledOnce();
    expect(container.querySelector('[aria-label="Fermer l\'aperçu"]')).not.toBeNull();
    act(() => root!.unmount());
    root = null;
    expect(revoked).toHaveBeenCalledWith("blob:test-image");
  });
});
