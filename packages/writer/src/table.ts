import type { TableCell, TableElement, Theme } from "@carpenter/dialect";
import { cpt, emu, esc, NS } from "./xml.js";
import { fillXml } from "./theme-build.js";

const TABLE_URI = "http://schemas.openxmlformats.org/drawingml/2006/table";

function weights(values: number[] | undefined, count: number): number[] {
  const raw = values && values.length === count ? values : Array.from({ length: count }, () => 1);
  const total = raw.reduce((sum, value) => sum + (Number.isFinite(value) && value > 0 ? value : 0), 0) || 1;
  return raw.map((value) => (Number.isFinite(value) && value > 0 ? value : 0) / total);
}

function typeface(font: string | undefined): string {
  return font === "major" ? "+mj-lt" : !font || font === "minor" ? "+mn-lt" : font;
}

function border(tag: "lnL" | "lnR" | "lnT" | "lnB", width: number, color: string, theme: Theme): string {
  if (width <= 0) return `<a:${tag} w="0"><a:noFill/></a:${tag}>`;
  return `<a:${tag} w="${Math.round(width * 9525)}"><a:solidFill>${fillXml(color, theme)}</a:solidFill></a:${tag}>`;
}

function cellXml(cell: TableCell, row: number, el: TableElement, theme: Theme): string {
  const style = el.style ?? {};
  const header = el.header !== false;
  const isHeader = header && row === 0;
  const fill = cell.fill ?? (isHeader ? style.headerFill ?? "accent1" : header && row > 0 && row % 2 === 0 ? style.bandFill ?? "lt2" : undefined);
  const color = cell.color ?? (isHeader ? style.headerColor ?? "lt1" : style.color ?? "dk1");
  const size = cell.size ?? style.size ?? 14;
  const bold = cell.bold ?? isHeader;
  const align = cell.align ?? "left";
  const anchor = cell.vAlign === "top" ? "t" : cell.vAlign === "bottom" ? "b" : "ctr";
  const borderColor = style.borderColor ?? "dk2";
  const borderWidth = style.borderWidth ?? 1;
  const run = cell.text
    ? `<a:r><a:rPr lang="en-US" sz="${cpt(size)}"${bold ? ' b="1"' : ""}${cell.italic ? ' i="1"' : ""}>` +
      `${color ? `<a:solidFill>${fillXml(color, theme)}</a:solidFill>` : ""}` +
      `<a:latin typeface="${esc(typeface(cell.font ?? style.font))}"/></a:rPr>` +
      `<a:t>${esc(cell.text)}</a:t></a:r>`
    : "";
  return (
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>` +
    `<a:p><a:pPr algn="${align === "center" ? "ctr" : align === "right" ? "r" : "l"}"/>${run}</a:p>` +
    `</a:txBody><a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="${anchor}">` +
    border("lnL", borderWidth, borderColor, theme) +
    border("lnR", borderWidth, borderColor, theme) +
    border("lnT", borderWidth, borderColor, theme) +
    border("lnB", borderWidth, borderColor, theme) +
    (fill ? `<a:solidFill>${fillXml(fill, theme)}</a:solidFill>` : `<a:noFill/>`) +
    `</a:tcPr></a:tc>`
  );
}

export function tableXml(el: TableElement, id: number, theme: Theme): string {
  const columns = Math.max(1, ...el.rows.map((row) => row.length));
  const colWeights = weights(el.columns, columns);
  const rowWeights = weights(el.rowHeights, el.rows.length);
  const header = el.header !== false;
  const grid = colWeights.map((w) => `<a:gridCol w="${emu(el.box.w * w)}"/>`).join("");
  const rows = el.rows
    .map((row, rowIndex) => {
      const cells = Array.from({ length: columns }, (_, col) =>
        cellXml(row[col] ?? { text: "" }, rowIndex, el, theme),
      ).join("");
      return `<a:tr h="${emu(rowWeights[rowIndex]! * el.box.h)}">${cells}</a:tr>`;
    })
    .join("");

  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"` +
    `${el.alt ? ` descr="${esc(el.alt)}"` : ""}/>` +
    `<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${emu(el.box.x)}" y="${emu(el.box.y)}"/>` +
    `<a:ext cx="${emu(el.box.w)}" cy="${emu(el.box.h)}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="${TABLE_URI}">` +
    `<a:tbl><a:tblPr firstRow="${header ? 1 : 0}" bandRow="${header ? 1 : 0}">` +
    `<a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>` +
    `<a:tblGrid>${grid}</a:tblGrid>${rows}</a:tbl>` +
    `</a:graphicData></a:graphic></p:graphicFrame>`
  );
}
