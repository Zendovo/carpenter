import type { StructuredTextItem } from "unpdf";
import type { DocumentTable } from "./types.js";

interface Cell {
  text: string;
  x: number;
  w: number;
}

interface Line {
  page: number;
  y: number;
  text: string;
  cells: Cell[];
}

interface Run {
  start: number;
  end: number;
  lines: Line[];
}

const ROW_TOLERANCE = 4;
const CELL_GAP = 10;
const COLUMN_TOLERANCE = 16;
const MAX_ROW_LENGTH = 90;
const MAX_ROW_GAP = 32;

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function cellGap(item: StructuredTextItem): number {
  return Math.max(CELL_GAP, item.fontSize * 0.9);
}

function groupLines(items: StructuredTextItem[], page: number): Line[] {
  const sorted = items
    .filter((item) => item.str.trim())
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: { y: number; items: StructuredTextItem[] }[] = [];

  for (const item of sorted) {
    const last = groups.at(-1);
    if (last && Math.abs(last.y - item.y) <= Math.max(2, item.height * 0.4)) {
      last.items.push(item);
    } else {
      groups.push({ y: item.y, items: [item] });
    }
  }

  const lines: Line[] = [];
  for (const group of groups) {
    const ordered = [...group.items].sort((a, b) => a.x - b.x);
    const cells: Cell[] = [];
    for (const item of ordered) {
      const text = clean(item.str);
      if (!text) continue;
      const prev = cells.at(-1);
      const gap = prev ? item.x - (prev.x + prev.w) : 0;
      if (!prev || gap > cellGap(item)) {
        cells.push({ text, x: item.x, w: item.width });
      } else {
        prev.text = `${prev.text} ${text}`.trim();
        prev.w = Math.max(prev.w, item.x + item.width - prev.x);
      }
    }
    if (cells.length === 0) continue;
    lines.push({
      page,
      y: group.y,
      text: cells.map((cell) => cell.text).join("   "),
      cells,
    });
  }
  return lines;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function isCandidate(line: Line): boolean {
  if (line.cells.length < 2) return false;
  const lengths = line.cells.map((cell) => cell.text.length);
  // Two-column body text also produces multiple x-aligned cells. Its cells are
  // long prose, whereas table cells are short labels/numbers.
  if (median(lengths) > MAX_ROW_LENGTH) return false;
  if (line.cells.every((cell) => /[.!?]$/.test(cell.text) && cell.text.length > 45)) return false;
  const proseCells = line.cells.filter((cell) => cell.text.split(/\s+/).length >= 4).length;
  if (proseCells >= Math.max(1, line.cells.length - 1)) return false;
  return true;
}

function clusterStarts(lines: Line[]): { x: number; count: number }[] {
  const starts = lines.flatMap((line) => line.cells.map((cell) => cell.x));
  starts.sort((a, b) => a - b);
  const clusters: { x: number; count: number }[] = [];
  for (const x of starts) {
    const last = clusters.at(-1);
    if (last && Math.abs(last.x - x) <= COLUMN_TOLERANCE) {
      last.x = (last.x * last.count + x) / (last.count + 1);
      last.count++;
    } else {
      clusters.push({ x, count: 1 });
    }
  }
  return clusters;
}

function captionFor(lines: Line[], start: number): string | undefined {
  for (let i = start - 1; i >= Math.max(0, start - 3); i--) {
    const text = lines[i]?.text.trim() ?? "";
    if (/^(?:table|tab\.)\s*\d+/i.test(text)) return text;
    if (text && !/^(?:figure|fig\.)\s*\d+/i.test(text)) {
      if (text.length > 3 && !/^\d+(?:\.\d+)*\s+/.test(text)) return undefined;
    }
  }
  return undefined;
}

function cellIsNumeric(text: string): boolean {
  return /\d/.test(text) && /^[\s$€£¥]*-?[\d,.]+(?:\s*%|x|×)?\s*$/i.test(text);
}

function confidenceOf(rows: string[][], columns: number): "high" | "medium" | "low" {
  const numeric = rows.flat().filter(cellIsNumeric).length;
  if (rows.length >= 4 && columns >= 3 && numeric >= 3) return "high";
  if (rows.length >= 3 && columns >= 2) return "medium";
  return "low";
}

function tableFromRun(run: Run, page: number, index: number, docId: string): DocumentTable | null {
  const allLines = run.lines;
  const lines = allLines.slice(run.start, run.end);
  if (lines.length < 3) return null;

  const columns = clusterStarts(lines)
    .filter((cluster) => cluster.count >= 2)
    .map((cluster) => cluster.x)
    .sort((a, b) => a - b);
  if (columns.length < 2) return null;

  const rows: string[][] = [];
  for (const line of lines) {
    const row = columns.map(() => "");
    for (const cell of line.cells) {
      let best = -1;
      let bestDistance = Infinity;
      for (let i = 0; i < columns.length; i++) {
        const distance = Math.abs(columns[i]! - cell.x);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
        }
      }
      if (best >= 0 && bestDistance <= COLUMN_TOLERANCE * 2) {
        row[best] = row[best] ? `${row[best]} ${cell.text}`.trim() : cell.text;
      }
    }
    if (row.filter(Boolean).length >= 2) rows.push(row);
  }
  if (rows.length < 3) return null;

  const first = rows[0]!;
  const firstNumeric = first.filter(cellIsNumeric).length;
  const hasHeader = firstNumeric < Math.max(1, Math.ceil(first.length / 2));
  const headers = hasHeader ? first : [];
  const dataRows = hasHeader ? rows.slice(1) : rows;
  if (dataRows.length < 2) return null;

  const caption = captionFor(allLines, run.start);
  const numericCells = rows.flat().filter(cellIsNumeric).length;
  if (!caption && numericCells === 0) return null;

  return {
    id: `${docId}:t${index}`,
    page,
    ...(caption ? { caption } : {}),
    headers,
    rows: dataRows,
    confidence: confidenceOf(dataRows, columns.length),
  };
}

/**
 * Reconstruct simple, well-aligned tables from PDF text positions. This is
 * intentionally conservative: long prose lines (two-column layouts) are
 * rejected, and confidence is reported so the agent can fall back to page text.
 */
export function extractTables(
  items: StructuredTextItem[][],
  docId: string,
): DocumentTable[] {
  const tables: DocumentTable[] = [];
  let tableIndex = 1;

  for (let pageIndex = 0; pageIndex < items.length; pageIndex++) {
    const lines = groupLines(items[pageIndex] ?? [], pageIndex + 1);
    let i = 0;
    while (i < lines.length) {
      if (!isCandidate(lines[i]!)) {
        i++;
        continue;
      }
      let j = i + 1;
      while (
        j < lines.length &&
        isCandidate(lines[j]!) &&
        Math.abs(lines[j]!.y - lines[j - 1]!.y) <= MAX_ROW_GAP
      ) {
        j++;
      }
      if (j - i >= 3) {
        const table = tableFromRun(
          { start: i, end: j, lines },
          pageIndex + 1,
          tableIndex,
          docId,
        );
        if (table) {
          tables.push(table);
          tableIndex++;
        }
      }
      i = j;
    }
  }
  return tables;
}

export function tableCard(table: DocumentTable): {
  id: string;
  page: number;
  caption?: string;
  rows: number;
  columns: number;
  headers: boolean;
  confidence: DocumentTable["confidence"];
} {
  return {
    id: table.id,
    page: table.page,
    ...(table.caption ? { caption: table.caption } : {}),
    rows: table.rows.length,
    columns: Math.max(table.headers.length, ...table.rows.map((row) => row.length)),
    headers: table.headers.length > 0,
    confidence: table.confidence,
  };
}

export function tableText(table: DocumentTable): string {
  const label = table.id.split(":").pop() ?? table.id;
  const lines = [
    `Table ${label} · page ${table.page} · ${table.rows.length} data rows · confidence ${table.confidence}`,
    ...(table.caption ? [`Caption: ${table.caption}`] : []),
  ];
  if (table.headers.length > 0) lines.push(`Headers: ${table.headers.join(" | ")}`);
  lines.push("Rows:");
  for (const row of table.rows) lines.push(row.map((cell) => cell || "—").join(" | "));
  return lines.join("\n");
}
