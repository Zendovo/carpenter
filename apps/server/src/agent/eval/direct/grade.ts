import { createHash } from "node:crypto";
import { posix } from "node:path";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { strFromU8, unzipSync } from "fflate";
import { EVAL_CASES } from "../cases.js";

interface Check {
  id: string;
  pass: boolean;
  expected?: unknown;
  actual?: unknown;
}

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: (XmlElement | string)[];
}

type XmlEntry = Record<string, unknown>;
type Parts = Record<string, Uint8Array>;
interface Relationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}
interface NativeSlide {
  id: string;
  part: string;
  xml: XmlElement;
  objects: XmlElement[];
}

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  trimValues: false,
  ignoreDeclaration: true,
});

const localName = (name: string) => name.split(":").at(-1)!;
const localIs = (node: XmlElement, name: string) => localName(node.name) === name;
const nodes = (node: XmlElement | undefined) => node?.children.filter((item): item is XmlElement => typeof item !== "string") ?? [];
const children = (node: XmlElement | undefined, name: string) => nodes(node).filter((item) => localIs(item, name));
const child = (node: XmlElement | undefined, name: string) => children(node, name)[0];
const attr = (node: XmlElement | undefined, name: string) => node?.attributes[name];
const relationshipId = (node: XmlElement | undefined) => Object.entries(node?.attributes ?? {}).find(([name]) =>
  name.includes(":") && localName(name) === "id")?.[1];
const text = (node: XmlElement | undefined): string => node?.children.map((item) => typeof item === "string" ? item : text(item)).join("") ?? "";
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function xmlContent(entries: XmlEntry[], preserveText = false): XmlElement["children"] {
  return entries.flatMap((entry): XmlElement["children"] => {
    if (entry["#text"] !== undefined) {
      const value = String(entry["#text"]);
      return preserveText || value.trim() ? [value] : [];
    }
    const name = Object.keys(entry).find((key) => key !== ":@" && !key.startsWith("?"));
    if (!name || !Array.isArray(entry[name])) return [];
    const attributes = Object.fromEntries(Object.entries(entry[":@"] ?? {})
      .sort(([left], [right]) => left.localeCompare(right)));
    const children = xmlContent(entry[name] as XmlEntry[], localName(name) === "t");
    return [{ name, attributes, children }];
  });
}

function readXml(parts: Parts, part: string, rootName?: string): XmlElement {
  const bytes = parts[part];
  if (!bytes) throw new Error(`Missing package part ${part}`);
  const source = strFromU8(bytes);
  if (/<!DOCTYPE/i.test(source) || XMLValidator.validate(source) !== true) throw new Error(`Malformed XML in ${part}`);
  const root = xmlContent(parser.parse(source) as XmlEntry[]).find((item): item is XmlElement => typeof item !== "string");
  if (!root || (rootName && !localIs(root, rootName))) throw new Error(`Unexpected root element in ${part}`);
  return root;
}

function resolveTarget(part: string, target: string): string {
  const path = decodeURI(target.split("#", 1)[0]!);
  const resolved = path.startsWith("/") ? posix.normalize(path).slice(1) : posix.join(posix.dirname(part), path);
  if (!resolved || resolved === ".." || resolved.startsWith("../")) throw new Error(`Invalid package target ${target}`);
  return resolved;
}

function relationships(parts: Parts, part: string): Relationship[] {
  const relPart = part ? posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`) : "_rels/.rels";
  if (!parts[relPart]) return [];
  const rels = children(readXml(parts, relPart, "Relationships"), "Relationship").map((node) => {
    const { Id, Type, Target, TargetMode } = node.attributes;
    if (!Id || !Type || !Target) throw new Error(`Incomplete relationship in ${relPart}`);
    const external = TargetMode === "External";
    return { id: Id, type: Type, target: external ? Target : resolveTarget(part, Target), external };
  });
  if (new Set(rels.map((rel) => rel.id)).size !== rels.length) throw new Error(`Duplicate relationship ID in ${relPart}`);
  return rels;
}

function relationTarget(rels: Relationship[], kind: string, id?: string): string | undefined {
  return rels.find((rel) => !rel.external && rel.type.endsWith(`/${kind}`) && (id === undefined || rel.id === id))?.target;
}

const objectTags = new Set(["sp", "pic", "graphicFrame", "cxnSp", "grpSp", "contentPart"]);
function slideObjects(node: XmlElement | undefined): XmlElement[] {
  return nodes(node).filter((item) => objectTags.has(localName(item.name)));
}
function descendantObjects(objects: XmlElement[]): XmlElement[] {
  return objects.flatMap((item) => localIs(item, "grpSp") ? descendantObjects(slideObjects(item)) : [item]);
}

function readPresentation(bytes: Uint8Array) {
  const parts = unzipSync(bytes);
  readXml(parts, "[Content_Types].xml", "Types");
  const rootRels = relationships(parts, "");
  const presentationPart = relationTarget(rootRels, "officeDocument");
  if (!presentationPart) throw new Error("Presentation relationship missing");
  const presentation = readXml(parts, presentationPart, "presentation");
  const rels = relationships(parts, presentationPart);
  const slides = children(child(presentation, "sldIdLst"), "sldId").map((node): NativeSlide => {
    const id = attr(node, "id");
    const relId = relationshipId(node);
    const part = relId && relationTarget(rels, "slide", relId);
    if (!id || !part) throw new Error("Slide ID or relationship missing");
    const xml = readXml(parts, part, "sld");
    const tree = child(child(xml, "cSld"), "spTree");
    if (!tree) throw new Error(`Shape tree missing in ${part}`);
    return { id, part, xml, objects: slideObjects(tree) };
  });
  if (slides.length === 0 || new Set(slides.map((slide) => slide.id)).size !== slides.length ||
      new Set(slides.map((slide) => slide.part)).size !== slides.length) {
    throw new Error("Presentation has no slides or contains duplicate slide entries");
  }
  return { parts, presentationPart, presentation, rootRels, rels, slides };
}

type NativePresentation = ReturnType<typeof readPresentation>;

// Inspect reachable internal parts, including layouts, charts and notes. The
// graph has back-references, so visit each part once.
function graph(parts: Parts, starts: string[]): Map<string, Relationship[]> {
  const visited = new Map<string, Relationship[]>();
  const queue = [...starts];
  for (let i = 0; i < queue.length; i++) {
    const part = queue[i]!;
    if (visited.has(part)) continue;
    if (!parts[part]) throw new Error(`Missing package dependency ${part}`);
    const rels = relationships(parts, part);
    visited.set(part, rels);
    for (const rel of rels) if (!rel.external) queue.push(rel.target);
  }
  return visited;
}

function paragraphs(body: XmlElement | undefined): string[] {
  return children(body, "p").map((paragraph) => nodes(paragraph).map((run) =>
    localIs(run, "br") ? "\n" : text(child(run, "t"))).join(""));
}

const shapeText = (node: XmlElement) => paragraphs(child(node, "txBody"));
function drawingGraphic(node: XmlElement, uriSuffix: string, tag: string): XmlElement | undefined {
  if (!localIs(node, "graphicFrame")) return undefined;
  const data = child(child(node, "graphic"), "graphicData");
  if (attr(data, "uri")?.endsWith(`/drawingml/2006/${uriSuffix}`)) return child(data, tag);
  return undefined;
}
const chartRef = (node: XmlElement) => drawingGraphic(node, "chart", "chart");
const nativeTable = (node: XmlElement) => drawingGraphic(node, "table", "tbl");

function placeholder(node: XmlElement): string | undefined {
  return attr(child(child(child(node, "nvSpPr"), "nvPr"), "ph"), "type");
}

function hasBody(slide: NativeSlide): boolean {
  const objects = descendantObjects(slide.objects);
  if (objects.some((node) => localIs(node, "pic") || nativeTable(node) || chartRef(node))) return true;
  const shapes = objects.filter((node) => shapeText(node).some((value) => value.trim()));
  const hasTitlePlaceholder = shapes.some((node) => ["title", "ctrTitle"].includes(placeholder(node) ?? ""));
  return hasTitlePlaceholder ? shapes.some((node) => !["title", "ctrTitle"].includes(placeholder(node) ?? "")) : shapes.length > 1;
}

function tableRows(table: XmlElement): string[][] {
  return children(table, "tr").map((row) => children(row, "tc").map((cell) => paragraphs(child(cell, "txBody")).join("\n")));
}

function narrativeChecks(deck: NativePresentation): Check[] {
  const allText = deck.slides.flatMap((slide) => descendantObjects(slide.objects).flatMap((node) => {
    const table = nativeTable(node);
    return table ? tableRows(table).flat() : shapeText(node);
  })).join("\n");
  const facts: [string, RegExp][] = [
    ["city", /\b(?:1|one|single)\s+city\b/i],
    ["duration", /\b12[\s-]*weeks?\b/i],
    ["couriers", /\b(?:4|four)\s+couriers?\b/i],
    ["budget", /(?:\$|USD\s*)24(?:,?000|k)\b|\b24(?:,?000|k)\s*(?:USD|dollars)\b/i],
    ["deliveries", /\b600\s+deliveries\b/i],
    ["on_time", /\b95\s*(?:%|percent)\s+(?:on[\s-]*time|of deliveries)|\bon[\s-]*time[^.\n]{0,40}\b95\s*(?:%|percent)/i],
  ];
  return facts.map(([id, pattern]) => ({ id: `fact_mention_${id}`, pass: pattern.test(allText) }));
}

const quarterLabels = ["Q1", "Q2", "Q3", "Q4"];
const volumes = [1200, 1500, 1800, 2100];
const deliverySeries = /\bdeliver(?:y|ies)\b/i;

function chartCache(ref: XmlElement | undefined, variant: "strCache" | "numCache"): string[] {
  const cache = child(ref, variant);
  const points = children(cache, "pt").sort((left, right) => Number(attr(left, "idx")) - Number(attr(right, "idx")));
  if (Number(attr(child(cache, "ptCount"), "val")) !== points.length ||
      !points.every((point, index) => attr(point, "idx") === String(index))) return [];
  return points.map((point) => text(child(point, "v")));
}

function workbookData(parts: Parts, chartPart: string, chartSpace: XmlElement, series: XmlElement) {
  const workbookId = relationshipId(child(chartSpace, "externalData"));
  const workbookPart = workbookId && relationTarget(relationships(parts, chartPart), "package", workbookId);
  if (!workbookPart) throw new Error("No embedded chart workbook relationship");
  const workbookParts = unzipSync(parts[workbookPart]!);
  readXml(workbookParts, "[Content_Types].xml", "Types");
  const book = relationTarget(relationships(workbookParts, ""), "officeDocument");
  if (!book) throw new Error("No workbook document relationship");
  const rels = relationships(workbookParts, book);
  const sheets = children(child(readXml(workbookParts, book, "workbook"), "sheets"), "sheet");
  const sharedStringsPart = relationTarget(rels, "sharedStrings");
  const shared = sharedStringsPart ? children(readXml(workbookParts, sharedStringsPart, "sst"), "si").map(text) : [];

  function range(ref: XmlElement | undefined): (number | string | null)[] {
    const formula = text(child(ref, "f"));
    const match = /^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(formula);
    if (!match) return [];
    const [, quoted, plain, column, start, endColumn, end] = match;
    const first = Number(start);
    const last = Number(end ?? start);
    if ((endColumn && column !== endColumn) || first < 1 || last < first || last - first > 1000) return [];
    const sheetName = quoted?.replaceAll("''", "'") ?? plain;
    const sheetId = relationshipId(sheets.find((sheet) => attr(sheet, "name") === sheetName));
    const sheetPart = sheetId && relationTarget(rels, "worksheet", sheetId);
    if (!sheetPart) return [];
    const sheetData = child(readXml(workbookParts, sheetPart, "worksheet"), "sheetData");
    const cells = new Map(children(sheetData, "row").flatMap((row) => children(row, "c"))
      .map((cell) => [attr(cell, "r"), cell] as const));
    return Array.from({ length: last - first + 1 }, (_, i) => {
      const cell = cells.get(`${column}${first + i}`);
      const value = text(child(cell, "v"));
      const type = attr(cell, "t");
      if (!cell) return null;
      if (type === "inlineStr") return text(child(cell, "is"));
      if (type === "s") return value && shared[Number(value)] !== undefined ? shared[Number(value)]! : null;
      if (type === "str") return value;
      return (!type || type === "n") && value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
    });
  }

  const nameRef = child(child(series, "tx"), "strRef");
  return {
    categories: range(child(child(series, "cat"), "strRef")),
    values: range(child(child(series, "val"), "numRef")),
    names: nameRef ? range(nameRef) : [text(child(child(series, "tx"), "v"))],
  };
}

function volumeChecks(deck: NativePresentation): Check[] {
  const slide = deck.slides[1];
  const expected = { categories: quarterLabels, values: volumes, series: 1, direction: "col" };
  const chart: Check = { id: "native_volume_chart", pass: false, expected };
  const workbook: Check = { id: "editable_volume_workbook", pass: false, expected };
  if (!slide) return [chart, workbook];
  const charts = descendantObjects(slide.objects).map(chartRef).filter((node) => node !== undefined);
  const chartId = relationshipId(charts[0]);
  const chartPart = chartId && relationTarget(relationships(deck.parts, slide.part), "chart", chartId);
  if (charts.length !== 1 || !chartPart) {
    chart.actual = { chartCount: charts.length, hasChartRelationship: Boolean(chartPart) };
    return [chart, workbook];
  }
  const chartSpace = readXml(deck.parts, chartPart, "chartSpace");
  const plot = child(child(chartSpace, "chart"), "plotArea");
  const plots = nodes(plot).filter((node) => localName(node.name).endsWith("Chart"));
  const column = child(plot, "barChart");
  const series = children(column, "ser");
  const name = chartCache(child(child(series[0], "tx"), "strRef"), "strCache")[0] ?? text(child(child(series[0], "tx"), "v"));
  const categories = chartCache(child(child(series[0], "cat"), "strRef"), "strCache");
  const values = chartCache(child(child(series[0], "val"), "numRef"), "numCache").map((value) => value.trim() ? Number(value) : null);
  const direction = attr(child(column, "barDir"), "val");
  chart.actual = { categories, values, series: series.length, direction, name };
  chart.pass = plots.length === 1 && direction === "col" && series.length === 1 && deliverySeries.test(name) &&
    equal(categories, quarterLabels) && equal(values, volumes);
  if (series[0]) {
    try {
      const data = workbookData(deck.parts, chartPart, chartSpace, series[0]);
      workbook.actual = data;
      workbook.pass = chart.pass && equal(data.categories, quarterLabels) && equal(data.values, volumes) && equal(data.names, [name]);
    } catch (error) {
      workbook.actual = String(error);
    }
  }
  return [chart, workbook];
}

const expectedRows = [
  ["Q1", "1200", "89", "8.40"], ["Q2", "1500", "91", "8.10"],
  ["Q3", "1800", "94", "7.60"], ["Q4", "2100", "96", "7.20"],
];
const expectedHeaders = [
  /^(?:quarter|qtr\.?)$/i, /^(?:deliveries|delivery (?:count|volume)|number of deliveries)$/i,
  /^on[ -]?time(?: (?:delivery|deliveries|rate))?\s*\(?\s*(?:%|percent|percentage)\s*\)?$/i,
  /^cost\s*(?:per|\/)\s*delivery\s*\(?\s*(?:USD|US dollars?|\$)\s*\)?$/i,
];

function matchesCell(value: string, expected: string, column: number): boolean {
  if (column === 0) return value.trim().toUpperCase() === expected;
  const number = "((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)";
  const pattern = column === 1 ? `${number}(?:\\s+deliveries)?` : column === 2
    ? `${number}\\s*(?:%|percent)?` : `(?:USD\\s*|\\$\\s*)?${number}(?:\\s*USD)?`;
  const match = value.trim().match(new RegExp(`^${pattern}$`, "i"));
  return Boolean(match && Number(match[1]!.replaceAll(",", "")) === Number(expected));
}

function tableChecks(deck: NativePresentation): Check[] {
  const tables = descendantObjects(deck.slides[2]?.objects ?? []).map(nativeTable).filter((item) => item !== undefined);
  const rows = tables[0] ? tableRows(tables[0]) : [];
  const hasHeader = tables[0] && !["0", "false"].includes(attr(child(tables[0], "tblPr"), "firstRow") ?? "");
  return [
    { id: "native_table", pass: tables.length === 1, expected: 1, actual: tables.length },
    { id: "table_headers_and_units", pass: tables.length === 1 && Boolean(hasHeader) && rows[0]?.length === 4 &&
      expectedHeaders.every((pattern, i) => pattern.test(rows[0]![i]!.trim())), actual: rows[0] },
    { id: "table_dataset", pass: tables.length === 1 && rows.length === 5 && expectedRows.every((row, i) => row.length === rows[i + 1]!.length &&
      row.every((value, column) => matchesCell(rows[i + 1]![column]!, value, column))), expected: expectedRows, actual: rows.slice(1) },
  ];
}

const relationOrder = (rels: Relationship[]) => [...rels].sort((left, right) => left.id.localeCompare(right.id));

function partFingerprint(parts: Parts, part: string): string {
  const hash = createHash("sha256");
  if (part.endsWith(".xml")) {
    const xml = readXml(parts, part);
    if (localIs(xml, "coreProperties")) {
      xml.children = xml.children.filter((item) => typeof item === "string" ||
        !["created", "modified", "lastPrinted"].includes(localName(item.name)));
    }
    hash.update(JSON.stringify(xml));
  } else {
    hash.update(parts[part]!);
  }
  return hash.digest("hex");
}

function dependencyFingerprints(parts: Parts, starts: string[]) {
  return [...graph(parts, starts)].sort(([left], [right]) => left.localeCompare(right)).map(([part, rels]) =>
    [part, partFingerprint(parts, part), relationOrder(rels)]);
}

function deckSettings(deck: NativePresentation) {
  const globalRels = deck.rels.filter((rel) => !rel.type.endsWith("/slide"));
  const metadata = deck.rootRels.filter((rel) => !rel.type.endsWith("/officeDocument"));
  return {
    presentation: { ...deck.presentation, children: deck.presentation.children.filter((item) =>
      typeof item === "string" || !localIs(item, "sldIdLst")) },
    relations: relationOrder([...globalRels, ...metadata]),
    dependencies: dependencyFingerprints(deck.parts, [...globalRels, ...metadata]
      .filter((rel) => !rel.external).map((rel) => rel.target)),
  };
}

function objectIdentity(node: XmlElement) {
  const properties = child(nodes(node).find((item) => localName(item.name).startsWith("nv")), "cNvPr");
  const transform = child(node, "xfrm") ?? child(child(node, "spPr") ?? child(node, "grpSpPr"), "xfrm");
  const origin = child(transform, "off");
  const size = child(transform, "ext");
  return {
    kind: localName(node.name), id: attr(properties, "id"), placeholder: placeholder(node),
    box: [attr(origin, "x"), attr(origin, "y"), attr(size, "cx"), attr(size, "cy")],
  };
}

function revisionChecks(before: NativePresentation, after: NativePresentation): Check[] {
  const originalOrder = before.slides.map((slide) => slide.id);
  const finalOrder = after.slides.map((slide) => slide.id);
  const original = before.slides[2];
  const edited = original && after.slides.find((slide) => slide.id === original.id);
  const originalObjects = original?.objects.map(objectIdentity) ?? [];
  const currentObjects = edited?.objects.map(objectIdentity) ?? [];
  const expectedTitle = ["Pilot rollout"];
  const expectedBody = ["Week 1: recruit 20 volunteers", "Week 2: run guided onboarding", "Week 3: review completion and feedback"];
  const targetText = (index: number) => {
    const id = originalObjects[index]?.id;
    const target = id && edited?.objects.find((node) => objectIdentity(node).id === id);
    return target ? shapeText(target) : [];
  };
  const actualTitle = targetText(0);
  const actualBody = targetText(1);
  const changedOtherSlides = before.slides.filter((slide) => slide.id !== original?.id).filter((slide) => {
    const saved = after.slides.find((candidate) => candidate.id === slide.id);
    return !saved || !equal(dependencyFingerprints(before.parts, [slide.part]), dependencyFingerprints(after.parts, [saved.part]));
  }).map((slide) => slide.id);
  const layout = (deck: NativePresentation, slide: NativeSlide | undefined) => slide &&
    relationTarget(relationships(deck.parts, slide.part), "slideLayout");
  const expectedLayout = layout(before, original);
  return [
    { id: "slide_order", pass: equal(originalOrder, finalOrder), expected: originalOrder, actual: finalOrder },
    { id: "other_slides_unchanged", pass: changedOtherSlides.length === 0, actual: changedOtherSlides },
    { id: "deck_settings_unchanged", pass: equal(deckSettings(before), deckSettings(after)) &&
      Boolean(expectedLayout && expectedLayout === layout(after, edited)) },
    { id: "element_ids_and_boxes", pass: originalObjects.length >= 2 && equal(originalObjects, currentObjects),
      expected: originalObjects, actual: currentObjects },
    { id: "requested_revision", pass: equal(actualTitle, expectedTitle) && equal(actualBody, expectedBody),
      expected: { title: expectedTitle, body: expectedBody }, actual: { title: actualTitle, body: actualBody } },
  ];
}

export interface PptxGrade {
  checks: Check[];
  automatedPass: boolean;
  artifactGradable: boolean;
  error?: string;
}

/** Structural checks of the final native deliverable, independent of how it was authored. */
export function gradePptx(caseId: string, before: Uint8Array, after: Uint8Array): PptxGrade {
  const testCase = EVAL_CASES.find((candidate) => candidate.id === caseId);
  if (!testCase) throw new Error(`Unknown PPTX evaluation case ${caseId}`);
  try {
    const state = readPresentation(after);
    const seed = readPresentation(before);
    graph(state.parts, state.rootRels.filter((rel) => !rel.external).map((rel) => rel.target));
    const checks: Check[] = [
      { id: "readable_pptx_package", pass: true },
      { id: "slide_count", pass: state.slides.length === testCase.slideCount,
        expected: testCase.slideCount, actual: state.slides.length },
    ];
    if (caseId === "revision") {
      checks.push(...revisionChecks(seed, state));
    } else {
      const firstText = (deck: NativePresentation) => descendantObjects(deck.slides[0]!.objects)
        .flatMap(shapeText).map((value) => value.trim()).filter(Boolean);
      const seedText = new Set(firstText(seed));
      const currentText = firstText(state);
      checks.push({ id: "seed_slide_replaced", pass: currentText.length > 0 && currentText.every((value) => !seedText.has(value)) });
      checks.push({ id: "slide_content_present", pass: state.slides.slice(1).every(hasBody) });
      if (caseId === "narrative") checks.push(...narrativeChecks(state));
      if (caseId === "quantitative") checks.push(...volumeChecks(state), ...tableChecks(state));
    }
    return { checks, automatedPass: checks.every((check) => check.pass), artifactGradable: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { checks: [{ id: "readable_pptx_package", pass: false, actual: message }],
      artifactGradable: false, automatedPass: false, error: message };
  }
}
