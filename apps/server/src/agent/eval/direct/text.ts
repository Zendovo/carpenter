import { attr, attrs, children, get, replaceChildren, setText, tag, xmlNode as x, xmlText, type XmlNode } from "./xml.js";

export const STAGE_EMU_PER_PX = 9525;
const CPT = 75;
const ALIGN = { left: "l", center: "ctr", right: "r", justify: "just" } as const;
const ANCHOR = { top: "t", middle: "ctr", bottom: "b" } as const;
export const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const PRESENTATION_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
export const DOC_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const DRAWING_NAMESPACES = { "xmlns:p": PRESENTATION_NS, "xmlns:a": DRAWING_NS, "xmlns:r": DOC_REL_NS };

export type Box = { x: number; y: number; w: number; h: number };
export type Fields = Record<string, unknown>;

export function record(value: unknown, name: string): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Fields;
}

export function stringValue(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  return value;
}

export function numberValue(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} must be a finite number`);
  return value;
}

export function boxValue(value: unknown, minimum = Number.EPSILON): Box {
  const raw = record(value, "box");
  const box = { x: numberValue(raw.x, "box.x"), y: numberValue(raw.y, "box.y"), w: numberValue(raw.w, "box.w"), h: numberValue(raw.h, "box.h") };
  if (box.w < minimum || box.h < minimum) throw new Error("box dimensions are too small");
  return box;
}

export function transform(box: Box): XmlNode {
  const emu = (n: number) => String(Math.round(n * STAGE_EMU_PER_PX));
  return x("a:xfrm", [x("a:off", [], { x: emu(box.x), y: emu(box.y) }), x("a:ext", [], { cx: emu(box.w), cy: emu(box.h) })]);
}

export function nativeBox(shape: XmlNode): Box | undefined {
  const t = get(shape, "p:spPr", "a:xfrm") ?? get(shape, "p:xfrm");
  const off = get(t, "a:off");
  const ext = get(t, "a:ext");
  const [x, y, w, h] = [attr(off, "x"), attr(off, "y"), attr(ext, "cx"), attr(ext, "cy")].map((value) => Number(value) / STAGE_EMU_PER_PX);
  return x !== undefined && y !== undefined && w !== undefined && h !== undefined && [x, y, w, h].every(Number.isFinite) ? { x, y, w, h } : undefined;
}

export function updateBox(shape: XmlNode, box: Box): void {
  const props = get(shape, "p:spPr");
  const existing = get(props, "a:xfrm") ?? get(shape, "p:xfrm");
  const next = transform(box);
  if (existing) {
    replaceChildren(existing, (entry) => ["a:off", "a:ext"].includes(tag(entry)), children(next));
  } else if (props) {
    children(props).unshift(next);
  } else {
    throw new Error("object does not contain a supported transform");
  }
}

function reversed(options: Record<string, string>, value: string | undefined): string | undefined {
  return Object.keys(options).find((key) => options[key] === value);
}

function mapped(options: Record<string, string>, value: unknown, name: string): string {
  if (typeof value !== "string" || !Object.hasOwn(options, value)) throw new Error(`unsupported ${name}`);
  return options[value]!;
}

export function colorNode(color: unknown): XmlNode {
  const value = stringValue(color, "color");
  if (/^#[a-f0-9]{6}$/i.test(value)) return x("a:srgbClr", [], { val: value.slice(1).toUpperCase() });
  if (/^(dk[12]|lt[12]|bg[12]|tx[12]|accent[1-6]|hlink|folHlink)$/.test(value)) return x("a:schemeClr", [], { val: value });
  throw new Error("color must be a six-digit hex color or a theme slot");
}

export function readColor(parent: XmlNode | undefined): string | undefined {
  const solid = get(parent, "a:solidFill");
  const rgb = attr(get(solid, "a:srgbClr"), "val");
  return rgb ? `#${rgb}` : attr(get(solid, "a:schemeClr"), "val");
}

function textRun(value: unknown, inherited?: XmlNode): XmlNode {
  const run = record(value, "text run");
  const props: Record<string, string> = { lang: "en-US" };
  const propChildren: XmlNode[] = [];
  for (const [source, target] of [["bold", "b"], ["italic", "i"], ["underline", "u"]] as const) {
    const input = run[source];
    if (input !== undefined) {
      if (typeof input !== "boolean") throw new Error(`${source} must be a boolean`);
      props[target] = input ? (source === "underline" ? "sng" : "1") : (source === "underline" ? "none" : "0");
    } else {
      const fallback = attr(inherited, target);
      if (fallback) props[target] = fallback;
    }
  }
  if (run.size !== undefined) {
    const n = numberValue(run.size, "font size");
    if (n <= 0) throw new Error("font size must be positive");
    props.sz = String(Math.round(n * CPT));
  } else if (attr(inherited, "sz")) props.sz = attr(inherited, "sz")!;
  const color = run.color ?? readColor(inherited);
  if (color !== undefined) propChildren.push(x("a:solidFill", [colorNode(color)]));
  const font = run.font === undefined ? attr(get(inherited, "a:latin"), "typeface") ?? "+mn-lt"
    : run.font === "major" ? "+mj-lt" : run.font === "minor" ? "+mn-lt" : stringValue(run.font, "font");
  propChildren.push(x("a:latin", [], { typeface: font }));
  const textNode = x("a:t");
  setText(textNode, stringValue(run.text, "text"));
  return x("a:r", [x("a:rPr", propChildren, props), textNode]);
}

function paragraph(input: unknown, inherited?: XmlNode): XmlNode {
  const value = record(input, "paragraph");
  if (!Array.isArray(value.runs)) throw new Error("paragraph runs must be an array");
  const level = value.level === undefined ? 0 : numberValue(value.level, "bullet level");
  if (!Number.isInteger(level) || level < 0 || level > 4) throw new Error("bullet level must be an integer from 0 to 4");
  const properties: Record<string, string> = { lvl: String(level) };
  const alignment = value.align === undefined ? attr(inherited, "algn") : mapped(ALIGN, value.align, "paragraph alignment");
  if (alignment) properties.algn = alignment;
  const children: XmlNode[] = [];
  for (const [key, name] of [["spaceBefore", "a:spcBef"], ["spaceAfter", "a:spcAft"]] as const) {
    if (value[key] !== undefined) children.push(x(name, [x("a:spcPts", [], { val: String(Math.round(numberValue(value[key], key) * CPT)) })]));
  }
  switch (value.bullet ?? "none") {
    case "none": children.push(x("a:buNone")); break;
    case "dot":
    case "dash": children.push(x("a:buFont", [], { typeface: "Arial" }), x("a:buChar", [], { char: value.bullet === "dot" ? "•" : "–" })); break;
    case "number": children.push(x("a:buAutoNum", [], { type: "arabicPeriod" })); break;
    default: throw new Error("unsupported bullet style");
  }
  if (value.bullet && value.bullet !== "none") Object.assign(properties, { marL: String(342900 * (level + 1)), indent: "-342900" });
  return x("a:p", [x("a:pPr", children, properties), ...value.runs.map((run: unknown) => textRun(run, get(inherited, "a:defRPr")))]);
}

export function setParagraphs(body: XmlNode, input: unknown, inherited?: XmlNode): void {
  if (!Array.isArray(input)) throw new Error("paragraphs must be an array");
  const paragraphs = input.length ? input.map((item) => paragraph(item, inherited)) : [x("a:p")];
  replaceChildren(body, (node) => tag(node) === "a:p", paragraphs);
}

export function readParagraphs(body: XmlNode): Fields[] {
  return children(body).filter((node) => tag(node) === "a:p").flatMap((p) => {
    const props = get(p, "a:pPr");
    const runs = children(p).filter((item) => ["a:r", "a:fld"].includes(tag(item))).map((r) => {
      const style = get(r, "a:rPr");
      const color = readColor(style);
      const font = attr(get(style, "a:latin"), "typeface");
      const size = attr(style, "sz");
      return {
        text: xmlText(get(r, "a:t")),
        ...(size && { size: Number(size) / CPT }),
        ...(attr(style, "b") === "1" && { bold: true }),
        ...(attr(style, "i") === "1" && { italic: true }),
        ...(attr(style, "u") && attr(style, "u") !== "none" && { underline: true }),
        ...(color && { color }),
        ...(font && { font: font === "+mj-lt" ? "major" : font === "+mn-lt" ? "minor" : font }),
      };
    });
    if (!runs.length && !props) return [];
    const align = reversed(ALIGN, attr(props, "algn"));
    const level = Number(attr(props, "lvl"));
    const bullet = get(props, "a:buAutoNum") ? "number" : attr(get(props, "a:buChar"), "char") === "–" ? "dash" : get(props, "a:buChar") ? "dot" : undefined;
    const spaceBefore = attr(get(props, "a:spcBef", "a:spcPts"), "val");
    const spaceAfter = attr(get(props, "a:spcAft", "a:spcPts"), "val");
    return [{ runs, ...(align && { align }), ...(level > 0 && { level }), ...(bullet && { bullet }),
      ...(spaceBefore && { spaceBefore: Number(spaceBefore) / CPT }), ...(spaceAfter && { spaceAfter: Number(spaceAfter) / CPT }) }];
  });
}

export function readAlignment(body: XmlNode): string | undefined {
  return reversed(ANCHOR, attr(get(body, "a:bodyPr"), "anchor"));
}

export function writeAlignment(body: XmlNode, value: unknown): void {
  const bodyProps = get(body, "a:bodyPr");
  if (!bodyProps) throw new Error("text body has no properties");
  Object.assign((bodyProps[":@"] ??= {}), { anchor: value === undefined ? "t" : mapped(ANCHOR, value, "vertical alignment") });
}

export function makeTextShape(element: Fields, nativeId: number, placeholder?: XmlNode): XmlNode {
  const box = boxValue(element.box);
  const body = x("p:txBody", [x("a:bodyPr", [], { wrap: "square", rtlCol: "0", anchor: "t" }), x("a:lstStyle")]);
  const inheritedBody = get(placeholder, "p:txBody");
  writeAlignment(body, element.vAlign ?? (inheritedBody && readAlignment(inheritedBody)));
  setParagraphs(body, element.paragraphs ?? [], get(inheritedBody, "a:lstStyle", "a:lvl1pPr"));
  const ph = get(placeholder, "p:nvSpPr", "p:nvPr", "p:ph");
  const identity = {
    id: String(nativeId),
    name: typeof element.slot === "string" ? element.slot : `TextBox ${nativeId - 1}`,
  };
  return x("p:sp", [
    x("p:nvSpPr", [
      x("p:cNvPr", [], identity),
      ph ? x("p:cNvSpPr", [x("a:spLocks", [], { noGrp: "1" })]) : x("p:cNvSpPr", [], { txBox: "1" }),
      x("p:nvPr", ph ? [x("p:ph", [], { ...attrs(ph) })] : []),
    ]),
    x("p:spPr", [transform(box), x("a:prstGeom", [x("a:avLst")], { prst: "rect" }), x("a:noFill")]),
    body,
  ]);
}
