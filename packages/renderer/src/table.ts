import type { TableCell, TableElement, Theme } from "@carpenter/dialect";
import { resolveColor } from "@carpenter/dialect";
import { fontFamilyCss } from "@carpenter/fonts";

function esc(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function weights(values: number[] | undefined, count: number): number[] {
  const raw = values && values.length === count ? values : Array.from({ length: count }, () => 1);
  const total = raw.reduce((sum, value) => sum + (Number.isFinite(value) && value > 0 ? value : 0), 0) || 1;
  return raw.map((value) => (Number.isFinite(value) && value > 0 ? value : 0) / total);
}

function family(font: string | undefined, theme: Theme): string {
  if (font === "major") return fontFamilyCss(theme.fonts.major);
  if (!font || font === "minor") return fontFamilyCss(theme.fonts.minor);
  return fontFamilyCss(font);
}

export function renderTable(el: TableElement, theme: Theme): string {
  const columns = Math.max(1, ...el.rows.map((row) => row.length));
  const colWeights = weights(el.columns, columns);
  const rowWeights = weights(el.rowHeights, el.rows.length);
  const style = el.style ?? {};
  const header = el.header !== false;
  const baseSize = style.size ?? 14;
  const baseColor = style.color ?? "dk1";
  const borderColor = style.borderColor ?? "dk2";
  const borderWidth = style.borderWidth ?? 1;
  const headerFill = style.headerFill ?? "accent1";
  const headerColor = style.headerColor ?? "lt1";
  const bandFill = style.bandFill ?? "lt2";

  const tdBase =
    "box-sizing:border-box;padding:6px 8px;line-height:1.2;overflow:hidden;" +
    "word-break:break-word;white-space:normal;" +
    `border:${borderWidth}px solid ${resolveColor(borderColor, theme)};`;

  let html =
    `<table class="tbl" style="width:100%;height:100%;table-layout:fixed;border-collapse:collapse;` +
    `color:${resolveColor(baseColor, theme)};font-family:${family(style.font, theme)}">`;
  html += `<colgroup>${colWeights.map((w) => `<col style="width:${w * 100}%">`).join("")}</colgroup><tbody>`;

  el.rows.forEach((row, rowIndex) => {
    const isHeader = header && rowIndex === 0;
    html += `<tr style="height:${rowWeights[rowIndex]! * el.box.h}px">`;
    for (let col = 0; col < columns; col++) {
      const cell: TableCell = row[col] ?? { text: "" };
      const fill = cell.fill ?? (isHeader ? headerFill : header && rowIndex > 0 && rowIndex % 2 === 0 ? bandFill : undefined);
      const color = cell.color ?? (isHeader ? headerColor : baseColor);
      const size = cell.size ?? baseSize;
      const align = cell.align ?? "left";
      const vAlign = cell.vAlign ?? "middle";
      const font = family(cell.font ?? style.font, theme);
      const weight = (cell.bold ?? isHeader) ? 700 : 400;
      html +=
        `<td data-row="${rowIndex}" data-col="${col}" style="${tdBase}` +
        `background:${fill ? resolveColor(fill, theme) : "transparent"};` +
        `color:${resolveColor(color, theme)};font-family:${font};font-size:${size}px;` +
        `font-weight:${weight};font-style:${cell.italic ? "italic" : "normal"};` +
        `text-align:${align};vertical-align:${vAlign}">${esc(cell.text)}</td>`;
    }
    html += `</tr>`;
  });

  return `${html}</tbody></table>`;
}
