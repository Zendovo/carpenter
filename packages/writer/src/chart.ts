import { zipSync } from "fflate";
import {
  chartColors,
  effectiveSeries,
  isPieChart,
  seriesColor,
  showLegend,
  type ChartElement,
  type ChartSeries,
  type ChartSpec,
  type LayoutSlot,
  type Theme,
} from "@carpenter/dialect";
import { emu, esc, hex, NS, rel, relsXml, RT } from "./xml.js";
import { fillXml } from "./theme-build.js";

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const CHART_NS =
  `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ` +
  `xmlns:a="${NS.a}" xmlns:r="${NS.r}"`;
const CAT_AX = "50010001";
const VAL_AX = "50010002";

const colName = (i: number): string => String.fromCharCode(65 + i);

function strCache(values: string[]): string {
  return (
    `<c:strCache><c:ptCount val="${values.length}"/>` +
    values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("") +
    `</c:strCache>`
  );
}

function numCache(values: number[]): string {
  return (
    `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>` +
    values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("") +
    `</c:numCache>`
  );
}

function serXml(chart: ChartSpec, series: ChartSeries, index: number, fg: string, theme: Theme): string {
  const col = colName(index + 1);
  const last = chart.categories.length + 1;
  const color = seriesColor(chart, index);
  const pie = isPieChart(chart.kind);
  const line = chart.kind === "line";
  const area = chart.kind === "area";

  const fill = pie
    ? ""
    : line
      ? `<a:ln w="28575"><a:solidFill>${fillXml(color, theme)}</a:solidFill></a:ln>`
      : area
        ? `<a:solidFill>${fillXml(color, theme)}</a:solidFill>` +
          `<a:ln w="19050"><a:solidFill>${fillXml(color, theme)}</a:solidFill></a:ln>`
        : `<a:solidFill>${fillXml(color, theme)}</a:solidFill>`;

  let points = "";
  if (pie) {
    const colors = chartColors(chart);
    const sliceLine =
      `<a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln>`;
    points = chart.categories
      .map(
        (_, i) =>
          `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr><a:solidFill>${fillXml(colors[i % colors.length]!, theme)}</a:solidFill>${sliceLine}</c:spPr></c:dPt>`,
      )
      .join("");
  }

  const labels = chart.dataLabels
    ? `<c:dLbls>${textPr(fg, theme.fonts.minor)}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/>` +
      `<c:showSerName val="0"/><c:showPercent val="${pie ? 1 : 0}"/><c:showBubbleSize val="0"/></c:dLbls>`
    : "";

  const marker = line ? `<c:marker><c:symbol val="circle"/><c:size val="5"/></c:marker>` : "";
  const invert = !line && !area && !pie ? `<c:invertIfNegative val="0"/>` : "";

  return (
    `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>` +
    `<c:tx><c:strRef><c:f>Sheet1!$${col}$1</c:f>${strCache([series.name])}</c:strRef></c:tx>` +
    `${fill ? `<c:spPr>${fill}</c:spPr>` : ""}${invert}${points}${marker}${labels}` +
    `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${last}</c:f>${strCache(chart.categories)}</c:strRef></c:cat>` +
    `<c:val><c:numRef><c:f>Sheet1!$${col}$2:$${col}$${last}</c:f>${numCache(series.values)}</c:numRef></c:val>` +
    `</c:ser>`
  );
}

function textPr(fg: string, font: string): string {
  return (
    `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000">` +
    `<a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="${esc(font)}"/>` +
    `</a:defRPr></a:pPr><a:endParaRPr lang="en-US"><a:latin typeface="${esc(font)}"/></a:endParaRPr></a:p></c:txPr>`
  );
}

const noFill = `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>`;

function titleXml(title: string, fg: string, font: string): string {
  return (
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400" b="1">` +
    `<a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="${esc(font)}"/></a:defRPr></a:pPr>` +
    `<a:r><a:rPr lang="en-US"><a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="${esc(font)}"/></a:rPr>` +
    `<a:t>${esc(title)}</a:t></a:r></a:p></c:rich></c:tx>` +
    `<c:overlay val="0"/>${noFill}${textPr(fg, font)}</c:title><c:autoTitleDeleted val="0"/>`
  );
}

function axesXml(kind: "bar" | "column" | "line" | "area", fg: string, font: string): string {
  const horizontal = kind === "bar";
  const catPos = horizontal ? "l" : "b";
  const valPos = horizontal ? "b" : "l";
  const grid = `<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="${fg}"><a:alpha val="20000"/></a:srgbClr></a:solidFill></a:ln></c:spPr></c:majorGridlines>`;
  const axisLine = `<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="${fg}"><a:alpha val="50000"/></a:srgbClr></a:solidFill></a:ln></c:spPr>`;

  const cat =
    `<c:catAx><c:axId val="${CAT_AX}"/><c:scaling><c:orientation val="minMax"/></c:scaling>` +
    `<c:delete val="0"/><c:axPos val="${catPos}"/>` +
    `<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/>` +
    `<c:tickLblPos val="nextTo"/>${axisLine}${textPr(fg, font)}<c:crossAx val="${VAL_AX}"/><c:crosses val="autoZero"/>` +
    `<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
  const val =
    `<c:valAx><c:axId val="${VAL_AX}"/><c:scaling><c:orientation val="minMax"/></c:scaling>` +
    `<c:delete val="0"/><c:axPos val="${valPos}"/>${grid}` +
    `<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/>` +
    `<c:tickLblPos val="nextTo"/>${axisLine}${textPr(fg, font)}<c:crossAx val="${CAT_AX}"/><c:crosses val="autoZero"/>` +
    `<c:crossBetween val="between"/></c:valAx>`;
  return cat + val;
}

function plotXml(chart: ChartSpec, fg: string, theme: Theme): string {
  const series = effectiveSeries(chart).map((s, i) => serXml(chart, s, i, fg, theme)).join("");
  const stacked = !!chart.stacked;
  const grouping = stacked ? "stacked" : "standard";

  switch (chart.kind) {
    case "column":
    case "bar":
      return (
        `<c:barChart><c:barDir val="${chart.kind === "bar" ? "bar" : "col"}"/>` +
        `<c:grouping val="${stacked ? "stacked" : "clustered"}"/><c:varyColors val="0"/>${series}` +
        `<c:gapWidth val="80"/><c:overlap val="${stacked ? 100 : -27}"/>` +
        `<c:axId val="${CAT_AX}"/><c:axId val="${VAL_AX}"/></c:barChart>` +
        axesXml(chart.kind, fg, theme.fonts.minor)
      );
    case "line":
      return (
        `<c:lineChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${series}` +
        `<c:marker val="1"/><c:axId val="${CAT_AX}"/><c:axId val="${VAL_AX}"/></c:lineChart>` +
        axesXml("line", fg, theme.fonts.minor)
      );
    case "area":
      return (
        `<c:areaChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${series}` +
        `<c:axId val="${CAT_AX}"/><c:axId val="${VAL_AX}"/></c:areaChart>` +
        axesXml("area", fg, theme.fonts.minor)
      );
    case "pie":
      return `<c:pieChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/></c:pieChart>`;
    case "doughnut":
      return (
        `<c:doughnutChart><c:varyColors val="1"/>${series}` +
        `<c:firstSliceAng val="0"/><c:holeSize val="50"/></c:doughnutChart>`
      );
  }
}

export function chartXml(el: ChartElement, dark: boolean, background: string, theme: Theme): string {
  const chart = el.chart;
  const fg = dark ? "F8FAFC" : "0F172A";
  const frame = `<c:spPr><a:noFill/><a:ln w="9525"><a:solidFill><a:srgbClr val="${hex(background)}"/></a:solidFill></a:ln></c:spPr>`;
  const legend = showLegend(chart)
    ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${noFill}${textPr(fg, theme.fonts.minor)}</c:legend>`
    : "";

  const plot = plotXml(chart, fg, theme);

  return (
    `${XML}<c:chartSpace ${CHART_NS}><c:roundedCorners val="0"/><c:chart>` +
    (chart.title ? titleXml(chart.title, fg, theme.fonts.minor) : "") +
    `<c:plotArea><c:layout/>${plot}${frame}</c:plotArea>${legend}` +
    `<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `${frame}${textPr(fg, theme.fonts.minor)}` +
    `<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`
  );
}

export function graphicFrameXml(
  el: ChartElement,
  id: number,
  rId: string,
  slot?: LayoutSlot,
): string {
  const ph = slot
    ? `<p:ph type="chart"${slot.idx !== undefined ? ` idx="${slot.idx}"` : ""}/>`
    : "";
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"/>` +
    `<p:cNvGraphicFramePr/><p:nvPr>${ph}</p:nvPr></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${emu(el.box.x)}" y="${emu(el.box.y)}"/>` +
    `<a:ext cx="${emu(el.box.w)}" cy="${emu(el.box.h)}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">` +
    `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ` +
    `xmlns:r="${NS.r}" r:id="${rId}"/></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export function chartRels(index: number): string {
  return relsXml([
    rel("rId1", RT.package, `../embeddings/Microsoft_Excel_Worksheet${index}.xlsx`),
  ]);
}

const ENC = new TextEncoder();

/** A minimal but valid XLSX backing the chart (inline strings, one numeric series block). */
export function chartWorkbook(el: ChartElement): Uint8Array {
  const chart = el.chart;
  const series = effectiveSeries(chart);
  const rows: string[] = [];

  const header =
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Category</t></is></c>` +
    series
      .map(
        (s, i) =>
          `<c r="${colName(i + 1)}1" t="inlineStr"><is><t>${esc(s.name)}</t></is></c>`,
      )
      .join("") +
    `</row>`;
  rows.push(header);

  chart.categories.forEach((cat, r) => {
    const rowNum = r + 2;
    const cells =
      `<c r="A${rowNum}" t="inlineStr"><is><t>${esc(cat)}</t></is></c>` +
      series
        .map(
          (s, i) =>
            `<c r="${colName(i + 1)}${rowNum}"><v>${s.values[r] ?? 0}</v></c>`,
        )
        .join("");
    rows.push(`<row r="${rowNum}">${cells}</row>`);
  });

  const sheet =
    `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rows.join("")}</sheetData></worksheet>`;

  const contentTypes =
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const rootRels = relsXml([
    rel("rId1", RT.officeDocument, "xl/workbook.xml"),
  ]);

  const workbook =
    `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="${NS.r}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const workbookRels = relsXml([
    rel("rId1", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet", "worksheets/sheet1.xml"),
    rel("rId2", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles", "styles.xml"),
  ]);

  const styles =
    `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`;

  return zipSync({
    "[Content_Types].xml": ENC.encode(contentTypes),
    "_rels/.rels": ENC.encode(rootRels),
    "xl/workbook.xml": ENC.encode(workbook),
    "xl/_rels/workbook.xml.rels": ENC.encode(workbookRels),
    "xl/worksheets/sheet1.xml": ENC.encode(sheet),
    "xl/styles.xml": ENC.encode(styles),
  });
}
