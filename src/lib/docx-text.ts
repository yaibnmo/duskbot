/**
 * Reads a Word .docx in the browser for its preview: finds word/document.xml in the zip (central directory), inflates it
 * with the platform's DecompressionStream, and returns its paragraphs with a rough kind (heading, list item, text).
 * Tables come back as rows of cell text. Nothing here runs content from the file.
 */

export type DocxBlock =
  | { kind: "h1" | "h2" | "h3" | "p" | "li"; text: string }
  | { kind: "table"; rows: string[][] };

const DOCX_MAX_BYTES = 25 * 1024 * 1024;
const XML_MAX_BYTES = 30 * 1024 * 1024;

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > XML_MAX_BYTES) { await reader.cancel(); throw new Error("size"); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}

/** The bytes of one member of a zip, or null when it is not there. */
export async function zipMember(buffer: ArrayBuffer, name: string): Promise<Uint8Array | null> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  // end of central directory: the last 0x06054b50 within the final 64 KiB
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("not a zip");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  for (let n = 0; n < count && at + 46 <= bytes.length; n += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const entry = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (entry !== name) continue;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new Error("bad zip");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    if (method === 0) return data;
    if (method === 8) return inflateRaw(data);
    throw new Error("unsupported compression");
  }
  return null;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function paragraphText(paragraph: Element): string {
  let out = "";
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (child.namespaceURI !== W) { walk(child); continue; }
      if (child.localName === "t") out += child.textContent ?? "";
      else if (child.localName === "tab") out += "\t";
      else if (child.localName === "br" || child.localName === "cr") out += "\n";
      else walk(child);
    }
  };
  walk(paragraph);
  return out;
}

function paragraphKind(paragraph: Element): "h1" | "h2" | "h3" | "p" | "li" {
  const props = Array.from(paragraph.children).find((child) => child.localName === "pPr");
  if (!props) return "p";
  const style = Array.from(props.children).find((child) => child.localName === "pStyle")?.getAttributeNS(W, "val") ?? "";
  if (Array.from(props.children).some((child) => child.localName === "numPr")) return "li";
  const heading = /^(?:heading|titre|title)\s*(\d)?$/i.exec(style.replace(/[^a-z0-9]/gi, " ").trim());
  if (/^title$/i.test(style)) return "h1";
  if (heading) {
    const level = Number(heading[1] ?? 1);
    return level <= 1 ? "h1" : level === 2 ? "h2" : "h3";
  }
  if (/list/i.test(style)) return "li";
  return "p";
}

export function docxBlocks(xml: string): DocxBlock[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  if (!body) return [];
  const blocks: DocxBlock[] = [];
  for (const node of Array.from(body.children)) {
    if (node.localName === "p") {
      const text = paragraphText(node).trim();
      if (text) blocks.push({ kind: paragraphKind(node), text });
    } else if (node.localName === "tbl") {
      const rows = Array.from(node.children).filter((row) => row.localName === "tr").map((row) =>
        Array.from(row.children).filter((cell) => cell.localName === "tc").map((cell) =>
          Array.from(cell.children).filter((child) => child.localName === "p").map(paragraphText).join("\n").trim()));
      if (rows.length) blocks.push({ kind: "table", rows: rows.slice(0, 500) });
    }
    if (blocks.length >= 5000) break;
  }
  return blocks;
}

export async function readDocx(buffer: ArrayBuffer): Promise<DocxBlock[]> {
  if (buffer.byteLength > DOCX_MAX_BYTES) throw new Error("size");
  const member = await zipMember(buffer, "word/document.xml");
  if (!member) throw new Error("not a docx");
  return docxBlocks(new TextDecoder().decode(member));
}
