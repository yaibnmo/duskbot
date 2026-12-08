// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { columnIndex, sharedStrings, sheetRows } from "./xlsx-table";

const parse = (text: string) => new DOMParser().parseFromString(text, "application/xml");

describe("perso xlsx reader", () => {
  it("turns column letters into indexes", () => {
    expect(columnIndex("A1")).toBe(0);
    expect(columnIndex("Z9")).toBe(25);
    expect(columnIndex("AB12")).toBe(27);
  });

  it("reads shared strings, numbers, inline text, booleans and gaps", () => {
    const strings = sharedStrings(parse('<sst xmlns="x"><si><t>Nom</t></si><si><r><t>Mon</t></r><r><t>tant</t></r></si><si><t>Café</t></si></sst>'));
    expect(strings).toEqual(["Nom", "Montant", "Café"]);
    const sheet = parse(`<worksheet xmlns="x"><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><v>4.5</v></c></row>
      <row r="4"><c r="A4" t="inlineStr"><is><t>Thé</t></is></c><c r="B4" t="b"><v>1</v></c></row>
    </sheetData></worksheet>`);
    expect(sheetRows(sheet, strings)).toEqual({
      rows: [["Nom", "Montant"], [], ["Café", "", "4.5"], ["Thé", "VRAI"]],
      truncated: false,
    });
  });
});
