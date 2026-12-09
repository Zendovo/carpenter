import {
  DEFAULT_THEME,
  isDarkColor,
  isPieChart,
  resolveColor,
  subschemaErrors,
  type Box,
  type ChartElement,
  type ChartKind,
  type ChartSpec,
  type TableElement,
} from "@carpenter/dialect";
import { chartRels, chartWorkbook, chartXml, graphicFrameXml, RT, tableXml } from "@carpenter/writer";
import { XMLParser } from "fast-xml-parser";
import type { ToolResult } from "../../tools.js";
import type { DirectDeck } from "./package.js";

const CHART_TYPE = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
const WORKBOOK_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const RELATIONSHIPS_TYPE = "application/vnd.openxmlformats-package.relationships+xml";

function slideRef(ref: unknown): number | string {
  if (typeof ref === "number" || typeof ref === "string") return ref;
  throw new Error("provide a slide id or ordinal");
}

function validate(kind: "chartElement" | "tableElement", el: ChartElement | TableElement) {
  const errors = subschemaErrors(kind, el);
  if (errors.length) throw new Error(errors.join("; "));
}

export function addDirectChart(deck: DirectDeck, args: Record<string, unknown>): ToolResult {
  const ref = slideRef(args.slide);
  const slideId = deck.resolveId(ref);
  const el: ChartElement = {
    id: "chart",
    type: "chart",
    role: "chart",
    chart: args.chart as ChartSpec,
    box: (args.box ?? { x: 160, y: 150, w: 960, h: 460 }) as Box,
  };
  validate("chartElement", el);
  for (const series of el.chart.series) {
    if (series.values.length !== el.chart.categories.length) {
      throw new Error(`series '${series.name}' has ${series.values.length} value(s) for ${el.chart.categories.length} categories`);
    }
  }
  const background = resolveColor(deck.readSlide(ref).bg?.color, DEFAULT_THEME, DEFAULT_THEME.colors.lt1);
  const id = deck.addNativeFrame(ref, (tx) => {
    let index = 1;
    while (tx.hasPart(`ppt/charts/chart${index}.xml`) ||
           tx.hasPart(`ppt/charts/_rels/chart${index}.xml.rels`) ||
           tx.hasPart(`ppt/embeddings/Microsoft_Excel_Worksheet${index}.xlsx`)) index++;
    const chartPart = `chart${index}.xml`;
    const rId = tx.relationshipId();
    tx.addPart(`ppt/charts/${chartPart}`, chartXml(el, isDarkColor(background), background, DEFAULT_THEME), CHART_TYPE);
    tx.addPart(`ppt/charts/_rels/${chartPart}.rels`, chartRels(index), RELATIONSHIPS_TYPE);
    tx.addPart(`ppt/embeddings/Microsoft_Excel_Worksheet${index}.xlsx`, chartWorkbook(el), WORKBOOK_TYPE);
    tx.addRelationship({ id: rId, type: RT.chart, target: `../charts/${chartPart}` });
    return { xml: graphicFrameXml(el, tx.objectId, rId), role: "chart", idPrefix: "chart" };
  });
  const warning = isPieChart(el.chart.kind) && el.chart.series.length > 1
    ? ` Advisory: ${el.chart.kind} charts render only the first series.`
    : "";
  return { ok: true, summary: `ADDED ${el.chart.kind} chart '${id}' to ${slideId}. It is a native PowerPoint chart.${warning}` };
}

export function addDirectTable(deck: DirectDeck, args: Record<string, unknown>): ToolResult {
  const ref = slideRef(args.slide);
  const slideId = deck.resolveId(ref);
  if (!Array.isArray(args.rows)) throw new Error("provide rows or resolve the extracted PDF table before creating a table");
  const headers = Array.isArray(args.headers) ? args.headers.map((cell) => String(cell ?? "")) : [];
  const body = args.rows.map((row) => Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : []);
  const allRows = headers.length ? [headers, ...body] : body;
  if (!allRows.length) throw new Error("table needs at least one row");
  const columnCount = Math.max(1, ...allRows.map((row) => row.length));
  const widths = Array.isArray(args.columns)
    ? args.columns.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const el: TableElement = {
    id: "table",
    type: "table",
    role: "table",
    box: (args.box ?? { x: 120, y: 150, w: 1040, h: 420 }) as Box,
    rows: allRows.map((row) => Array.from({ length: columnCount }, (_, i) => ({ text: row[i] ?? "" }))),
    header: args.header !== false,
    ...(widths.length === columnCount ? { columns: widths } : {}),
    ...(headers.length ? { alt: headers.join(" / ") } : {}),
  };
  validate("tableElement", el);
  const id = deck.addNativeFrame(ref, ({ objectId }) => ({
    xml: tableXml(el, objectId, DEFAULT_THEME), role: "table", idPrefix: "table",
  }));
  return { ok: true, summary: `ADDED table '${id}' to ${slideId} (${allRows.length}×${columnCount}). It is a native PowerPoint table.` };
}

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, trimValues: false });
const decoder = new TextDecoder();

function field(node: unknown, ...keys: string[]): unknown {
  for (const key of keys) {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

function children(node: unknown): unknown[] {
  return node === undefined ? [] : Array.isArray(node) ? node : [node];
}

function string(node: unknown): string {
  if (typeof node === "string") return node;
  const text = field(node, "#text");
  return typeof text === "string" ? text : "";
}

function bodyText(body: unknown): string {
  return children(field(body, "p")).map((paragraph) =>
    children(field(paragraph, "r")).map((run) => string(field(run, "t"))).join(""),
  ).join("\n");
}

function cache(node: unknown): string[] {
  return children(field(node, "pt"))
    .sort((a, b) => Number(field(a, "@_idx")) - Number(field(b, "@_idx")))
    .map((point) => string(field(point, "v")));
}

function readChart(bytes: Uint8Array): ChartSpec | undefined {
  const chart = field(parser.parse(decoder.decode(bytes)), "chartSpace", "chart");
  const plot = field(chart, "plotArea");
  const kinds: [string, ChartKind][] = [
    ["barChart", field(plot, "barChart", "barDir", "@_val") === "bar" ? "bar" : "column"],
    ["lineChart", "line"], ["areaChart", "area"], ["pieChart", "pie"], ["doughnutChart", "doughnut"],
  ];
  for (const [tag, kind] of kinds) {
    const entry = field(plot, tag);
    if (entry === undefined) continue;
    const allSeries = children(field(entry, "ser"));
    const categories = cache(field(allSeries[0], "cat", "strRef", "strCache"));
    const series = allSeries.map((item) => ({
      name: cache(field(item, "tx", "strRef", "strCache"))[0] ?? "",
      values: cache(field(item, "val", "numRef", "numCache")).map(Number),
    }));
    const title = bodyText(field(chart, "title", "tx", "rich"));
    const grouping = field(entry, "grouping", "@_val");
    return {
      kind, categories, series,
      ...(title ? { title } : {}),
      ...(grouping === "stacked" || grouping === "percentStacked" ? { stacked: true } : {}),
      legend: field(chart, "legend") !== undefined,
      dataLabels: allSeries.some((item) => field(item, "dLbls", "showVal", "@_val") === "1"),
    };
  }
}

/** A transient tool view extracted from the actual slide frame and related chart part. */
export function readNativeDataFrame(
  xml: string,
  readPart: (path: string) => Uint8Array | undefined,
  resolveRelationship: (id: string) => string | undefined,
): Record<string, unknown> | undefined {
  const frame = field(parser.parse(xml), "graphicFrame");
  const data = field(frame, "graphic", "graphicData");
  const table = field(data, "tbl");
  if (table !== undefined) {
    const rows = children(field(table, "tr")).map((row) =>
      children(field(row, "tc")).map((cell) => ({ text: bodyText(field(cell, "txBody")) })));
    const columns = children(field(table, "tblGrid", "gridCol")).map((column) => Number(field(column, "@_w")));
    const total = columns.reduce((sum, width) => sum + width, 0);
    const firstRow = field(table, "tblPr", "@_firstRow");
    return {
      type: "table", role: "table", rows, header: firstRow === "1" || firstRow === "true",
      ...(total > 0 ? { columns: columns.map((width) => width / total) } : {}),
    };
  }
  const relationship = field(data, "chart", "@_id");
  if (typeof relationship !== "string") return undefined;
  const part = resolveRelationship(relationship);
  const bytes = part ? readPart(part) : undefined;
  const chart = bytes ? readChart(bytes) : undefined;
  return chart ? { type: "chart", role: "chart", chart, alt: chart.title ?? "chart" } : undefined;
}
