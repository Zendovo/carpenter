import path from "node:path";
import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import {
  DEFAULT_LAYOUTS,
  DEFAULT_THEME,
  THEME_COLOR_KEYS,
  maskError,
  type Background,
  type ChartElement,
  type ChartKind,
  type ChartSpec,
  type Deck,
  type Element,
  type Paragraph,
  type Run,
  type ShapeElement,
  type ShapeKind,
  type ShapeStroke,
  type Slide,
  type TextElement,
  type Theme,
  type ThemeColorKey,
  type Transition,
  type VectorPath,
} from "@carpenter/dialect";
import { imageSize } from "@carpenter/writer";
import type { ProjectAsset } from "../state/store.js";

const EMU_PER_PX = 9525;
const XML_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

type Xml = Record<string, any>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) =>
    ["sp", "pic", "graphicFrame", "p", "r", "sldId", "Relationship", "ser", "pt", "dPt"].includes(name),
});

const asArray = <T = Xml>(value: unknown): T[] => {
  if (value === undefined || value === null || value === "") return [];
  return Array.isArray(value) ? (value as T[]) : [value as T];
};

const textOf = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const node = value as Xml;
    if (typeof node["#text"] === "string") return node["#text"];
  }
  return "";
};

const num = (value: unknown, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const schemeKey = (value: string | undefined): ThemeColorKey | undefined => {
  if (!value) return undefined;
  const map: Record<string, ThemeColorKey> = {
    bg1: "lt1",
    tx1: "dk1",
    bg2: "lt2",
    tx2: "dk2",
    dk1: "dk1",
    lt1: "lt1",
    dk2: "dk2",
    lt2: "lt2",
    accent1: "accent1",
    accent2: "accent2",
    accent3: "accent3",
    accent4: "accent4",
    accent5: "accent5",
    accent6: "accent6",
    hlink: "hlink",
    folHlink: "folHlink",
  };
  return map[value];
};

const colorFromFill = (fill: unknown): string | undefined => {
  if (!fill || typeof fill !== "object") return undefined;
  const node = fill as Xml;
  const srgb = node.srgbClr?.["@val"] ?? node.sysClr?.["@lastClr"] ?? node.sysClr?.["@val"];
  if (typeof srgb === "string") return `#${srgb.replace(/^#/, "").toUpperCase()}`;
  const scheme = node.schemeClr?.["@val"];
  if (typeof scheme === "string") return schemeKey(scheme);
  return undefined;
};

const solidFill = (value: unknown): string | undefined => {
  if (!value || typeof value !== "object") return undefined;
  return colorFromFill((value as Xml).solidFill);
};

interface Relationships {
  target: string;
  type: string;
}

function relsPath(part: string): string {
  return path.posix.join(path.posix.dirname(part), "_rels", `${path.posix.basename(part)}.rels`);
}

function resolvePath(basePart: string, target: string): string {
  return path.posix.normalize(path.posix.join(path.posix.dirname(basePart), target.replace(/^\//, "")));
}

function relationships(zip: Record<string, Uint8Array>, part: string): Map<string, Relationships> {
  const map = new Map<string, Relationships>();
  const bytes = zip[relsPath(part)];
  if (!bytes) return map;
  try {
    const doc = parser.parse(Buffer.from(bytes).toString("utf8")) as Xml;
    for (const rel of asArray<Xml>(doc.Relationships?.Relationship)) {
      const id = rel["@Id"];
      const target = rel["@Target"];
      const type = rel["@Type"];
      if (typeof id === "string" && typeof target === "string" && typeof type === "string") {
        map.set(id, { target: resolvePath(part, target), type });
      }
    }
  } catch {
    /* malformed rels — treat as empty */
  }
  return map;
}

function parseXml(zip: Record<string, Uint8Array>, part: string): Xml | null {
  const bytes = zip[part];
  if (!bytes) return null;
  try {
    return parser.parse(Buffer.from(bytes).toString("utf8")) as Xml;
  } catch {
    return null;
  }
}

function themeFrom(zip: Record<string, Uint8Array>): Theme {
  const pathKey =
    "ppt/theme/theme1.xml" in zip
      ? "ppt/theme/theme1.xml"
      : Object.keys(zip).find((k) => /^ppt\/theme\/theme\d+\.xml$/.test(k));
  const doc = pathKey ? parseXml(zip, pathKey) : null;
  const elements = doc?.theme?.themeElements;
  if (!elements) return { ...DEFAULT_THEME, name: "Imported theme", description: "Imported from PowerPoint." };

  const scheme = elements.clrScheme ?? {};
  const colors = {} as Theme["colors"];
  for (const key of THEME_COLOR_KEYS) {
    const node = scheme[key];
    const value =
      node?.srgbClr?.["@val"] ??
      node?.sysClr?.["@lastClr"] ??
      node?.sysClr?.["@val"] ??
      DEFAULT_THEME.colors[key].replace(/^#/, "");
    colors[key] = `#${String(value).replace(/^#/, "").toUpperCase()}`;
  }

  return {
    name: typeof doc?.theme?.["@name"] === "string" ? doc.theme["@name"] : "Imported theme",
    description: "Imported from PowerPoint.",
    colors,
    fonts: {
      major: elements.fontScheme?.majorFont?.latin?.["@typeface"] || DEFAULT_THEME.fonts.major,
      minor: elements.fontScheme?.minorFont?.latin?.["@typeface"] || DEFAULT_THEME.fonts.minor,
    },
  };
}

function fontSlot(typeface: unknown, theme: Theme): "major" | "minor" | undefined {
  if (typeof typeface !== "string" || !typeface) return undefined;
  if (typeface === "+mj-lt" || typeface === theme.fonts.major) return "major";
  if (typeface === "+mn-lt" || typeface === theme.fonts.minor) return "minor";
  return undefined;
}

function paragraphFrom(node: Xml, theme: Theme, fontScale: number): Paragraph | null {
  const pPr = node.pPr ?? {};
  const runs: Run[] = [];

  for (const run of asArray<Xml>(node.r)) {
    const rPr = run.rPr ?? {};
    const text = textOf(run.t);
    if (!text) continue;
    const size = rPr["@sz"] !== undefined ? Math.round((num(rPr["@sz"]) / 75) * fontScale * 10) / 10 : undefined;
    const color = solidFill(rPr);
    const font = fontSlot(rPr.latin?.["@typeface"], theme);
    const r: Run = { text };
    if (rPr["@b"] === "1" || rPr["@b"] === "true") r.bold = true;
    if (rPr["@i"] === "1" || rPr["@i"] === "true") r.italic = true;
    if (rPr["@u"] && rPr["@u"] !== "none") r.underline = true;
    if (size !== undefined && size > 0) r.size = Math.min(400, size);
    if (color) r.color = color;
    if (font) r.font = font;
    runs.push(r);
  }

  if (runs.length === 0) return null;
  if (!runs.some((r) => r.text.trim().length > 0)) return null;
  const p: Paragraph = { runs };
  const align = pPr["@algn"];
  if (align === "ctr") p.align = "center";
  else if (align === "r") p.align = "right";
  else if (align === "just") p.align = "justify";
  else if (align === "l") p.align = "left";
  const level = num(pPr["@lvl"], 0);
  if (level > 0) p.level = Math.min(4, level);

  if (pPr.buNone !== undefined) p.bullet = "none";
  else if (pPr.buAutoNum !== undefined) p.bullet = "number";
  else if (pPr.buChar !== undefined) {
    const char = String(pPr.buChar["@char"] ?? "");
    p.bullet = char === "–" || char === "-" ? "dash" : "dot";
  }

  const before = pPr.spcBef?.spcPts?.["@val"];
  const after = pPr.spcAft?.spcPts?.["@val"];
  if (before !== undefined) p.spaceBefore = Math.round((num(before) / 75) * fontScale * 10) / 10;
  if (after !== undefined) p.spaceAfter = Math.round((num(after) / 75) * fontScale * 10) / 10;
  return p;
}

function textFromShape(shape: Xml, theme: Theme, fontScale: number): { paragraphs: Paragraph[]; vAlign?: "top" | "middle" | "bottom" } | null {
  const txBody = shape.txBody;
  if (!txBody) return null;
  const paragraphs = asArray<Xml>(txBody.p)
    .map((p) => paragraphFrom(p, theme, fontScale))
    .filter((p): p is Paragraph => p !== null);
  if (paragraphs.length === 0) return null;
  const anchor = txBody.bodyPr?.["@anchor"];
  const vAlign = anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top";
  return { paragraphs, vAlign };
}

interface PlaceholderBox {
  box: { x: number; y: number; w: number; h: number };
}

function layoutPlaceholders(
  zip: Record<string, Uint8Array>,
  layoutPath: string,
  scaleX: number,
  scaleY: number,
): Map<string, PlaceholderBox> {
  const map = new Map<string, PlaceholderBox>();
  const doc = parseXml(zip, layoutPath);
  if (!doc) return map;
  for (const shape of asArray<Xml>(doc.sldLayout?.cSld?.spTree?.sp)) {
    const ph = shape.nvSpPr?.nvPr?.ph;
    if (!ph) continue;
    const type = ph["@type"];
    const idx = ph["@idx"];
    const xfrm = shape.spPr?.xfrm;
    if (!type || !xfrm?.off || !xfrm?.ext) continue;
    const box = {
      x: Math.round((num(xfrm.off["@x"]) / EMU_PER_PX) * scaleX),
      y: Math.round((num(xfrm.off["@y"]) / EMU_PER_PX) * scaleY),
      w: Math.round((num(xfrm.ext["@cx"]) / EMU_PER_PX) * scaleX),
      h: Math.round((num(xfrm.ext["@cy"]) / EMU_PER_PX) * scaleY),
    };
    map.set(`${type}:${idx ?? ""}`, { box });
    if (!map.has(`${type}:`)) map.set(`${type}:`, { box });
  }
  return map;
}

function boxFromXfrm(
  xfrm: Xml | undefined,
  scaleX: number,
  scaleY: number,
  connector = false,
): { x: number; y: number; w: number; h: number } | null {
  if (!xfrm?.off || !xfrm?.ext) return null;
  let x = (num(xfrm.off["@x"]) / EMU_PER_PX) * scaleX;
  let y = (num(xfrm.off["@y"]) / EMU_PER_PX) * scaleY;
  let w = (num(xfrm.ext["@cx"]) / EMU_PER_PX) * scaleX;
  let h = (num(xfrm.ext["@cy"]) / EMU_PER_PX) * scaleY;
  if (connector) {
    const right = Math.max(0, Math.min(1280, x + w));
    const bottom = Math.max(0, Math.min(720, y + h));
    x = Math.max(0, Math.min(1280, x));
    y = Math.max(0, Math.min(720, y));
    w = Math.max(0, right - x);
    h = Math.max(0, bottom - y);
    return w > 0 || h > 0 ? { x, y, w, h } : null;
  }
  x = Math.max(0, Math.min(1279, x));
  y = Math.max(0, Math.min(719, y));
  w = Math.max(1, Math.min(1280 - x, w));
  h = Math.max(1, Math.min(720 - y, h));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

interface Imported {
  manifest: Deck;
  assets: Map<string, ProjectAsset>;
  warnings: string[];
}

interface AssetStore {
  assets: Map<string, ProjectAsset>;
  byPath: Map<string, string>;
  next: number;
}

function addAsset(store: AssetStore, zip: Record<string, Uint8Array>, part: string): string | null {
  const existing = store.byPath.get(part);
  if (existing) return existing;
  const raw = zip[part];
  if (!raw) return null;
  const ext = (part.split(".").pop() ?? "png").toLowerCase();
  if (!["png", "jpg", "jpeg", "gif", "svg"].includes(ext)) return null;
  const mime =
    ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "gif"
        ? "image/gif"
        : ext === "svg"
          ? "image/svg+xml"
          : "image/png";
  const bytes = new Uint8Array(raw.length);
  bytes.set(raw);
  const src = `assets/import-${++store.next}.${ext === "jpeg" ? "jpg" : ext}`;
  store.assets.set(src, { bytes, mime, ...(imageSize(bytes) ?? {}) });
  store.byPath.set(part, src);
  return src;
}

function chartKind(plotArea: Xml): { kind: ChartKind; stacked: boolean; chart: Xml } | null {
  if (plotArea.barChart) {
    const bar = plotArea.barChart;
    const dir = bar.barDir?.["@val"];
    return {
      kind: dir === "bar" ? "bar" : "column",
      stacked: bar.grouping?.["@val"] === "stacked" || bar.grouping?.["@val"] === "percentStacked",
      chart: bar,
    };
  }
  if (plotArea.lineChart) {
    return {
      kind: "line",
      stacked: plotArea.lineChart.grouping?.["@val"] === "stacked",
      chart: plotArea.lineChart,
    };
  }
  if (plotArea.areaChart) {
    return {
      kind: "area",
      stacked: plotArea.areaChart.grouping?.["@val"] === "stacked",
      chart: plotArea.areaChart,
    };
  }
  if (plotArea.pieChart) return { kind: "pie", stacked: false, chart: plotArea.pieChart };
  if (plotArea.doughnutChart) return { kind: "doughnut", stacked: false, chart: plotArea.doughnutChart };
  return null;
}

function cachePoints(cache: Xml | undefined): string[] {
  return asArray<Xml>(cache?.pt)
    .map((p) => textOf(p.v))
    .filter((v) => v !== "");
}

function chartFrom(
  zip: Record<string, Uint8Array>,
  chartPath: string,
  theme: Theme,
): ChartSpec | null {
  const doc = parseXml(zip, chartPath);
  const chart = doc?.chartSpace?.chart;
  if (!chart?.plotArea) return null;
  const info = chartKind(chart.plotArea);
  if (!info) return null;

  const series: { name: string; values: number[] }[] = [];
  let categories: string[] = [];
  const colors: string[] = [];
  let dataLabels = false;

  for (const [index, ser] of asArray<Xml>(info.chart.ser).slice(0, 8).entries()) {
    const cat =
      cachePoints(ser.cat?.strRef?.strCache) ||
      cachePoints(ser.cat?.numRef?.numCache);
    const values = asArray<Xml>(ser.val?.numRef?.numCache?.pt)
      .map((p) => num(textOf(p.v), Number.NaN))
      .filter((v) => Number.isFinite(v));
    if (cat.length > 0 && categories.length === 0) categories = cat;
    if (values.length === 0) continue;
    const name =
      cachePoints(ser.tx?.strRef?.strCache)[0] ||
      textOf(ser.tx?.v) ||
      `Series ${index + 1}`;
    series.push({ name, values });
    const color = solidFill(ser.spPr);
    if (color) colors.push(color);
    if (ser.dLbls?.showVal?.["@val"] === "1") dataLabels = true;
  }

  if (series.length === 0 || categories.length === 0) return null;
  const len = Math.min(50, categories.length, ...series.map((s) => s.values.length));
  if (len === 0) return null;
  const spec: ChartSpec = {
    kind: info.kind,
    categories: categories.slice(0, len),
    series: series.map((s) => ({ name: s.name, values: s.values.slice(0, len) })),
    legend: chart.legend !== undefined,
    dataLabels,
  };
  if (info.stacked) spec.stacked = true;
  const title = asArray<Xml>(chart.title?.tx?.rich?.p?.r)
    .map((r) => textOf(r.t))
    .join("") || cachePoints(chart.title?.tx?.strRef?.strCache)[0];
  if (title) spec.title = title;
  if (colors.length === series.length) spec.colors = colors;
  return spec;
}

function notesFrom(
  zip: Record<string, Uint8Array>,
  notesPath: string,
  theme: Theme,
  fontScale: number,
): string | undefined {
  const doc = parseXml(zip, notesPath);
  if (!doc) return undefined;
  for (const shape of asArray<Xml>(doc.notes?.cSld?.spTree?.sp)) {
    const ph = shape.nvSpPr?.nvPr?.ph;
    if (ph?.["@type"] !== "body") continue;
    const text = textFromShape(shape, theme, fontScale);
    if (!text) continue;
    return text.paragraphs
      .map((p) => p.runs.map((r) => r.text).join(""))
      .join("\n")
      .trim();
  }
  return undefined;
}

const PRST_SHAPES: Record<string, ShapeKind> = {
  rect: "rect",
  roundRect: "roundRect",
  ellipse: "ellipse",
  triangle: "triangle",
  diamond: "diamond",
  hexagon: "hexagon",
  star5: "star5",
  line: "line",
};

function strokeFrom(ln: Xml | undefined, scale: number): ShapeStroke | undefined {
  if (!ln) return undefined;
  if (ln.noFill !== undefined) return { color: "dk1", width: 0, dash: "solid" };
  const width = ln["@w"] !== undefined ? Math.round((num(ln["@w"]) / EMU_PER_PX) * scale * 10) / 10 : 2;
  const color = solidFill(ln) ?? "dk1";
  const dashVal = ln.prstDash?.["@val"];
  const dash = dashVal === "dash" ? "dash" : dashVal === "sysDot" || dashVal === "dot" ? "dot" : "solid";
  return { color, width: Math.max(0, Math.min(50, width)), dash };
}

function arrowFrom(ln: Xml | undefined): "end" | "start" | "both" | undefined {
  if (!ln) return undefined;
  const head = ln.headEnd?.["@type"];
  const tail = ln.tailEnd?.["@type"];
  const hasHead = typeof head === "string" && head !== "none";
  const hasTail = typeof tail === "string" && tail !== "none";
  return hasHead && hasTail ? "both" : hasHead ? "start" : hasTail ? "end" : undefined;
}

function flips(spPr: Xml): { flipH?: boolean; flipV?: boolean } {
  return {
    ...(spPr.xfrm?.["@flipH"] === "1" || spPr.xfrm?.["@flipH"] === "true" ? { flipH: true } : {}),
    ...(spPr.xfrm?.["@flipV"] === "1" || spPr.xfrm?.["@flipV"] === "true" ? { flipV: true } : {}),
  };
}

const orderedXml = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "@", removeNSPrefix: true,
  parseTagValue: false, parseAttributeValue: false,
});

function orderedChild(nodes: Xml[] | undefined, name: string): Xml | undefined {
  return nodes?.find((node) => name in node);
}

function nativePaths(bytes: Uint8Array): Map<string, VectorPath[]> {
  const geometry = new Map<string, VectorPath[]>();
  const doc = orderedXml.parse(new TextDecoder().decode(bytes)) as Xml[];
  const slide = orderedChild(doc, "sld")?.sld;
  const content = orderedChild(slide, "cSld")?.cSld;
  const tree: Xml[] = orderedChild(content, "spTree")?.spTree ?? [];
  for (const node of tree) {
    const shape = node.sp ?? node.pic;
    if (!shape) continue;
    const nv = node.sp ? orderedChild(shape, "nvSpPr")?.nvSpPr : orderedChild(shape, "nvPicPr")?.nvPicPr;
    const id = orderedChild(nv, "cNvPr")?.[":@"]?.["@id"];
    const props = orderedChild(shape, "spPr")?.spPr;
    const custom = orderedChild(props, "custGeom")?.custGeom;
    const list: Xml[] = orderedChild(custom, "pathLst")?.pathLst ?? [];
    if (!id || !list.length) continue;

    const paths: VectorPath[] = [];
    let unsupported = false;
    for (const node of list) {
      const width = num(node[":@"]?.["@w"]);
      const height = num(node[":@"]?.["@h"]);
      if (width <= 0 || height <= 0) { unsupported = true; break; }
      let subpath: VectorPath | undefined;
      for (const command of asArray<Xml>(node.path)) {
        if (command.close !== undefined && subpath) {
          subpath.closed = true;
          continue;
        }
        const point = orderedChild(command.moveTo ?? command.lnTo, "pt")?.[":@"];
        if (!point) { unsupported = true; break; }
        if (command.moveTo !== undefined) {
          subpath = { points: [] };
          paths.push(subpath);
        }
        subpath?.points.push({ x: Math.max(0, Math.min(1, num(point["@x"]) / width)), y: Math.max(0, Math.min(1, num(point["@y"]) / height)) });
      }
    }
    if (!unsupported && paths.length && paths.every((p) => p.points.length >= (p.closed ? 3 : 2))) geometry.set(String(id), paths);
  }
  return geometry;
}

function shapeFromSp(shape: Xml, box: ShapeElement["box"], scale: number, native?: VectorPath[]): ShapeElement | null {
  const spPr = shape.spPr ?? {};
  const prst = spPr.prstGeom?.["@prst"];
  let kind: ShapeKind | undefined = PRST_SHAPES[prst];
  let points: ShapeElement["points"];
  let paths: ShapeElement["paths"];

  if (!kind) {
    if (native && (native.length > 1 || native[0]?.closed)) {
      kind = "path";
      paths = native;
    } else if (native?.[0]) {
      kind = "polyline";
      points = native[0].points;
    }
  }
  if (!kind) {
    const pathNode = asArray<Xml>(spPr.custGeom?.pathLst?.path)[0];
    if (!pathNode) return null;
    const pw = num(pathNode["@w"], emuFor(box.w));
    const ph = num(pathNode["@h"], emuFor(box.h));
    const cmds = [...asArray<Xml>(pathNode.moveTo), ...asArray<Xml>(pathNode.lnTo)];
    const pts = cmds
      .map((c) => c.pt)
      .filter((p): p is Xml => !!p && typeof p === "object")
      .map((p) => ({
        x: Math.max(0, Math.min(1, num(p["@x"]) / Math.max(1, pw))),
        y: Math.max(0, Math.min(1, num(p["@y"]) / Math.max(1, ph))),
      }));
    if (pts.length < 2) return null;
    kind = "polyline";
    points = pts;
  }

  const lineLike = kind === "line" || kind === "polyline";
  if (
    spPr.solidFill === undefined &&
    spPr.noFill === undefined &&
    spPr.ln === undefined &&
    spPr.custGeom === undefined
  ) {
    return null;
  }
  const fill =
    spPr.noFill !== undefined
      ? "none"
      : solidFill(spPr) ?? (lineLike ? "none" : undefined);
  const ln = spPr.ln;
  const el: ShapeElement = {
    id: "",
    type: "shape",
    role: lineLike ? "line" : "shape",
    box,
    shape: kind,
    ...(fill ? { fill } : {}),
    ...(ln ? { stroke: strokeFrom(ln, scale) } : {}),
    ...(flips(spPr)),
  };
  const arrow = arrowFrom(ln);
  if (arrow) {
    el.arrow = arrow;
    if (kind === "line" && arrow === "end") el.shape = "arrow";
  }
  if (points) el.points = points;
  if (paths) el.paths = paths;
  const name = shape.nvSpPr?.cNvPr?.["@descr"] ?? shape.nvSpPr?.cNvPr?.["@name"];
  if (typeof name === "string" && name.trim()) el.alt = name.trim().slice(0, 500);
  return el;
}

function emuFor(px: number): number {
  return Math.round(px * EMU_PER_PX);
}

function shapeFromCxn(shape: Xml, box: ShapeElement["box"], scale: number): ShapeElement | null {
  const spPr = shape.spPr ?? {};
  const prst = spPr.prstGeom?.["@prst"];
  const kind: ShapeKind | undefined =
    prst === "line" ? "line" :
    prst === "bentConnector3" || prst === "bentConnector2" || prst === "bentConnector4" ? "elbow" :
    prst === "curvedConnector3" || prst === "curvedConnector2" || prst === "curvedConnector4" ? "curve" :
    undefined;
  if (!kind) return null;
  const ln = spPr.ln;
  const el: ShapeElement = {
    id: "",
    type: "shape",
    role: "line",
    box,
    shape: kind,
    fill: "none",
    ...(ln ? { stroke: strokeFrom(ln, scale) } : {}),
    ...(flips(spPr)),
  };
  const arrow = arrowFrom(ln);
  if (arrow) {
    el.arrow = arrow;
    if (kind === "line" && arrow === "end") el.shape = "arrow";
  }
  const name = shape.nvCxnSpPr?.cNvPr?.["@descr"] ?? shape.nvCxnSpPr?.cNvPr?.["@name"];
  if (typeof name === "string" && name.trim()) el.alt = name.trim().slice(0, 500);
  return el;
}

function transitionFrom(sld: Xml): Transition | undefined {
  const t = sld.transition;
  if (!t || typeof t !== "object") return undefined;
  const type =
    t.fade !== undefined ? "fade" :
    t.push !== undefined ? "push" :
    t.wipe !== undefined ? "wipe" :
    t.zoom !== undefined ? "zoom" :
    undefined;
  if (!type) return undefined;
  const duration = t["@spd"] === "fast" ? 300 : t["@spd"] === "slow" ? 900 : 500;
  const rawDir = t.push?.["@dir"] ?? t.wipe?.["@dir"];
  const direction =
    rawDir === "r" ? "right" :
    rawDir === "u" ? "up" :
    rawDir === "d" ? "down" :
    "left";
  return {
    type,
    duration,
    ...(type === "push" || type === "wipe" ? { direction } : {}),
  };
}

export function importPptx(bytes: Uint8Array, filename: string): Imported {
  const zip = unzipSync(bytes) as Record<string, Uint8Array>;
  const presentation = parseXml(zip, "ppt/presentation.xml");
  if (!presentation?.presentation) throw new Error("not a PowerPoint presentation (missing ppt/presentation.xml)");

  const presRels = relationships(zip, "ppt/presentation.xml");
  const slidePaths = asArray<Xml>(presentation.presentation.sldIdLst?.sldId)
    .map((s) => presRels.get(String(s["@id"]))?.target)
    .filter((p): p is string => typeof p === "string" && p in zip);
  if (slidePaths.length === 0) throw new Error("presentation has no readable slides");

  const size = presentation.presentation.sldSz ?? {};
  const widthEmu = num(size["@cx"], 12192000);
  const heightEmu = num(size["@cy"], 6858000);
  const scaleX = 1280 / (widthEmu / EMU_PER_PX);
  const scaleY = 720 / (heightEmu / EMU_PER_PX);
  const fontScale = (scaleX + scaleY) / 2;

  const theme = themeFrom(zip);
  const store: AssetStore = { assets: new Map(), byPath: new Map(), next: 0 };
  const warnings: string[] = [];
  const slides: Slide[] = [];

  slidePaths.forEach((slidePath, index) => {
    const doc = parseXml(zip, slidePath);
    const sld = doc?.sld;
    if (!sld?.cSld) return;
    const rels = relationships(zip, slidePath);
    const layoutRel = [...rels.values()].find((r) => r.type.endsWith("/slideLayout"));
    const placeholders = layoutRel ? layoutPlaceholders(zip, layoutRel.target, scaleX, scaleY) : new Map();

    const slide: Slide = {
      id: `s${index + 1}`,
      layout: "blank",
      elements: [],
    };
    const name = sld.cSld["@name"];
    if (typeof name === "string" && name.trim() && !/^Slide \d+$/i.test(name.trim())) {
      slide.name = name.trim().slice(0, 100);
    }
    const transition = transitionFrom(sld);
    if (transition) slide.transition = transition;

    // Background
    const bgPr = sld.cSld.bg?.bgPr;
    if (bgPr) {
      const color = solidFill(bgPr);
      if (color) slide.bg = { color } satisfies Background;
      const blip = bgPr.blipFill?.blip;
      if (blip?.["@embed"]) {
        const media = rels.get(String(blip["@embed"]));
        const src = media ? addAsset(store, zip, media.target) : null;
        if (src) slide.bg = { image: src, fit: "cover" };
      }
    }

    let elIndex = 0;
    const nextId = () => `s${index + 1}.e${++elIndex}`;
    const spTree = sld.cSld.spTree ?? {};
    const hasCustom = [...asArray<Xml>(spTree.sp), ...asArray<Xml>(spTree.pic)].some((node) => node.spPr?.custGeom);
    let paths = new Map<string, VectorPath[]>();
    if (hasCustom) {
      try { paths = nativePaths(zip[slidePath]!); } catch { /* fall back to preset and single-path import */ }
    }

    for (const shape of asArray<Xml>(spTree.sp)) {
      const native = paths.get(String(shape.nvSpPr?.cNvPr?.["@id"]));
      const ph = shape.nvSpPr?.nvPr?.ph;
      const type = ph?.["@type"];
      const idx = ph?.["@idx"];
      const key = type ? `${type}:${idx ?? ""}` : "";
      const phBox = type ? placeholders.get(key) ?? placeholders.get(`${type}:`) : undefined;
      const box = boxFromXfrm(shape.spPr?.xfrm, scaleX, scaleY) ?? phBox?.box;
      if (!box) continue;
      const shapeBox = shape.spPr?.prstGeom?.["@prst"] === "line"
        ? boxFromXfrm(shape.spPr?.xfrm, scaleX, scaleY, true)
        : box;
      const text = textFromShape(shape, theme, fontScale);
      if (!text) {
        if (ph || !shapeBox) continue;
        const shapeEl = shapeFromSp(shape, shapeBox, fontScale, native);
        if (shapeEl) {
          shapeEl.id = nextId();
          slide.elements.push(shapeEl);
        }
        continue;
      }
      const el: Omit<TextElement, "id"> = {
        type: "text",
        role: typeof type === "string" ? type : "text",
        box,
        paragraphs: text.paragraphs,
        ...(text.vAlign ? { vAlign: text.vAlign } : {}),
      };
      // Shapes with text (e.g. a filled label box) need both parts: native shape
      // behind, editable text on top. Plain text boxes/placeholders have no visual fill.
      const spPr = shape.spPr ?? {};
      if (
        !type && shapeBox &&
        (spPr.solidFill !== undefined || spPr.ln !== undefined || spPr.custGeom !== undefined)
      ) {
        const shapeEl = shapeFromSp(shape, shapeBox, fontScale, native);
        if (shapeEl) {
          shapeEl.id = nextId();
          slide.elements.push(shapeEl);
        }
      }
      slide.elements.push({ ...el, id: nextId() });
    }

    for (const cxn of asArray<Xml>(spTree.cxnSp)) {
      const box = boxFromXfrm(cxn.spPr?.xfrm, scaleX, scaleY, true);
      if (!box) continue;
      const shapeEl = shapeFromCxn(cxn, box, fontScale);
      if (shapeEl) {
        shapeEl.id = nextId();
        slide.elements.push(shapeEl);
      }
    }

    for (const pic of asArray<Xml>(spTree.pic)) {
      const box = boxFromXfrm(pic.spPr?.xfrm, scaleX, scaleY);
      const embed = pic.blipFill?.blip?.["@embed"];
      if (!box || !embed) continue;
      const media = rels.get(String(embed));
      const src = media ? addAsset(store, zip, media.target) : null;
      if (!src) {
        warnings.push(`slide ${index + 1}: image ${String(embed)} missing`);
        continue;
      }
      const native = paths.get(String(pic.nvPicPr?.cNvPr?.["@id"]));
      const points = native?.length === 1 && native[0]?.closed ? [...native[0].points] : [];
      if (points.length > 1 && points[0]!.x === points.at(-1)!.x && points[0]!.y === points.at(-1)!.y) points.pop();
      const mask = { kind: "polygon" as const, points };
      slide.elements.push({
        id: nextId(),
        type: "image",
        role: "image",
        box,
        src,
        fit: "fill",
        ...(points.length >= 3 && points.length <= 256 && !maskError(mask) ? { mask } : {}),
        ...(pic.nvPicPr?.cNvPr?.["@descr"] ? { alt: String(pic.nvPicPr.cNvPr["@descr"]) } : {}),
      });
    }

    for (const frame of asArray<Xml>(spTree.graphicFrame)) {
      const box = boxFromXfrm(frame.xfrm, scaleX, scaleY);
      const chartRef = frame.graphic?.graphicData?.chart;
      if (!box || !chartRef?.["@id"]) continue;
      const chartRel = rels.get(String(chartRef["@id"]));
      const spec = chartRel ? chartFrom(zip, chartRel.target, theme) : null;
      if (!spec) {
        warnings.push(`slide ${index + 1}: chart could not be imported`);
        continue;
      }
      const el: ChartElement = {
        id: nextId(),
        type: "chart",
        role: "chart",
        box,
        chart: spec,
        alt: spec.title ?? "chart",
      };
      slide.elements.push(el);
    }

    const notesRel = [...rels.values()].find((r) => r.type.endsWith("/notesSlide"));
    if (notesRel) {
      const notes = notesFrom(zip, notesRel.target, theme, fontScale);
      if (notes) slide.notes = notes.slice(0, 10000);
    }

    slides.push(slide);
  });

  if (slides.length === 0) throw new Error("no slides could be imported");

  const core = parseXml(zip, "docProps/core.xml");
  const title =
    textOf(core?.coreProperties?.title) ||
    filename.replace(/\.pptx$/i, "").replace(/[-_]+/g, " ").trim() ||
    "Imported deck";

  const manifest: Deck = {
    version: 1,
    title,
    theme,
    layouts: DEFAULT_LAYOUTS,
    slides,
  };
  return { manifest, assets: store.assets, warnings };
}

export type { Imported };
