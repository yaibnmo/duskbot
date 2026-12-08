/**
 * perso: reads an Excel .xlsx in the browser for the side viewer, with no library: the sheet list, shared strings and
 * each sheet's cell values (numbers and text, never formulas run). Bounded so a huge workbook cannot fill memory.
 */
import { zipMember } from "./docx-text";

export interface XlsxSheet { name: string; rows: string[][]; truncated: boolean }

export const XLSX_MAX_ROWS = 2000;
export const XLSX_MAX_COLS = 60;

const decoder = new TextDecoder();
const xml = (bytes: Uint8Array | null) => bytes ? new DOMParser().parseFromString(decoder.decode(bytes), "application/xml") : null;
/** Every descendant with this local name, whatever its namespace prefix (the walk avoids engines' NS lookups). */
function byTag(node: Document | Element, tag: string): Element[] {
  const found: Element[] = [];
  const walk = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (child.localName === tag || child.nodeName.split(":").at(-1) === tag) found.push(child);
      walk(child);
    }
  };
  const start = "documentElement" in node ? node.documentElement : node;
  if (start) {
    if (start !== node && (start.localName === tag)) found.push(start);
    walk(start);
  }
  return found;
}

/** "AB12" → 27 (0-based column). */
export function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() ?? "";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function sharedStrings(doc: Document | null): string[] {
  if (!doc) return [];
  return byTag(doc, "si").map((si) => byTag(si, "t").map((t) => t.textContent ?? "").join(""));
}

export function sheetRows(doc: Document, strings: string[]): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let truncated = false;
  for (const row of byTag(doc, "row")) {
    if (rows.length >= XLSX_MAX_ROWS) { truncated = true; break; }
    const at = Number(row.getAttribute("r")) - 1;
    const index = Number.isInteger(at) && at >= rows.length ? at : rows.length;
    while (rows.length < index && rows.length < XLSX_MAX_ROWS) rows.push([]);
    const cells: string[] = [];
    for (const cell of byTag(row, "c")) {
      const col = cell.getAttribute("r") ? columnIndex(cell.getAttribute("r")!) : cells.length;
      if (col < 0 || col >= XLSX_MAX_COLS) { if (col >= XLSX_MAX_COLS) truncated = true; continue; }
      const type = cell.getAttribute("t");
      const value = byTag(cell, "v")[0]?.textContent ?? "";
      const text = type === "s" ? strings[Number(value)] ?? ""
        : type === "inlineStr" ? byTag(cell, "t").map((t) => t.textContent ?? "").join("")
        : type === "b" ? (value === "1" ? "VRAI" : "FAUX")
        : value;
      while (cells.length < col) cells.push("");
      cells[col] = text;
    }
    rows.push(cells);
  }
  while (rows.length && rows.at(-1)!.every((cell) => cell === "")) rows.pop();
  return { rows, truncated };
}

export async function readXlsx(buffer: ArrayBuffer): Promise<XlsxSheet[]> {
  const workbook = xml(await zipMember(buffer, "xl/workbook.xml"));
  if (!workbook) throw new Error("format");
  const rels = xml(await zipMember(buffer, "xl/_rels/workbook.xml.rels"));
  const targets = new Map<string, string>();
  if (rels) for (const rel of byTag(rels, "Relationship")) targets.set(rel.getAttribute("Id") ?? "", rel.getAttribute("Target") ?? "");
  const strings = sharedStrings(xml(await zipMember(buffer, "xl/sharedStrings.xml")));
  const sheets: XlsxSheet[] = [];
  const entries = byTag(workbook, "sheet");
  for (const [index, sheet] of entries.entries()) {
    if (sheets.length >= 20) break;
    const id = sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? sheet.getAttribute("r:id") ?? "";
    let target = targets.get(id) ?? `worksheets/sheet${index + 1}.xml`;
    target = target.replace(/^\/+/, "").replace(/^\.\.\//, "");
    if (!target.startsWith("xl/")) target = `xl/${target}`;
    const doc = xml(await zipMember(buffer, target));
    if (!doc) continue;
    sheets.push({ name: sheet.getAttribute("name") ?? `Feuille ${index + 1}`, ...sheetRows(doc, strings) });
  }
  if (!sheets.length) throw new Error("format");
  return sheets;
}
