import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { applyPatch, type PatchOp } from "@carpenter/dialect";
import { readNativeDataFrame } from "./data.js";
import {
  type Box, type Fields, boxValue, colorNode, DOC_REL_NS, DRAWING_NAMESPACES, makeTextShape, nativeBox,
  readAlignment, readColor, readParagraphs, record, setParagraphs, stringValue, updateBox, writeAlignment,
} from "./text.js";
import { attr, attrs, children, get, parseXml, replaceChildren, serializeXml, setText, tag, xmlNode as x, xmlText, type XmlNode } from "./xml.js";

type Ref = number | string;
type Parts = Record<string, Uint8Array>;
type ElementIdentity = { id: string; role?: string; slot?: string };
type SlideIdentity = { id: string; objects: Record<string, ElementIdentity>; nextObjectId: number };
type Layout = { id: string; part: string; name: string; slots: string[] };
type SlideRef = { nativeId: number; relationship: string; part: string; identity: SlideIdentity };
type Relationship = { id: string; type: string; target: string };
type FrameFactory = (context: {
  objectId: number;
  slidePart: string;
  relationshipId(): string;
  hasPart(part: string): boolean;
  addPart(part: string, content: string | Uint8Array, contentType: string): void;
  addRelationship(relationship: Relationship): void;
}) => string | { xml: string; role?: string; idPrefix?: string };

export type DirectPatch = PatchOp;
export type DirectSeed = {
  slides?: { id: string; elements?: ElementIdentity[] }[];
  layouts?: { id: string; slots?: string[] }[];
};
export type DirectElementView = Fields & ElementIdentity & { type: string; box?: Box };
export type DirectSlideView = {
  id: string;
  name?: string;
  layout?: string;
  bg?: { color: string };
  notes?: string;
  elements: DirectElementView[];
};

export class UnsupportedDirectCapability extends Error {}

const PRESENTATION = "ppt/presentation.xml";
const TYPES = "[Content_Types].xml";
const CONTENT_PREFIX = "application/vnd.openxmlformats-officedocument.presentationml.";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const SHAPE_TAGS = new Set(["p:sp", "p:cxnSp", "p:pic", "p:graphicFrame", "p:grpSp"]);
const OBJECT_NV_TAGS = new Set(["p:nvSpPr", "p:nvCxnSpPr", "p:nvPicPr", "p:nvGraphicFramePr", "p:nvGrpSpPr"]);

function relsPath(part: string): string {
  return path.posix.join(path.posix.dirname(part), "_rels", `${path.posix.basename(part)}.rels`);
}

function relationshipXml({ id, type, target }: Relationship): XmlNode {
  return x("Relationship", [], { Id: id, Type: type, Target: target });
}

function parsePart(parts: Parts, part: string): XmlNode[] {
  const bytes = parts[part];
  if (!bytes) throw new Error(`missing PowerPoint part: ${part}`);
  return parseXml(strFromU8(bytes));
}

function writePart(parts: Parts, part: string, nodes: XmlNode[]): void {
  parts[part] = strToU8(serializeXml(nodes));
}

function root(nodes: XmlNode[], expected: string): XmlNode {
  const result = nodes.find((node) => tag(node) === expected);
  if (!result) throw new Error(`PowerPoint part has no ${expected}`);
  return result;
}

function optionalRelationships(parts: Parts, part: string): XmlNode[] {
  const relPart = relsPath(part);
  return parts[relPart] ? parsePart(parts, relPart) : parseXml(`${XML_HEADER}<Relationships xmlns="${REL_NS}"/>`);
}

function relNodes(document: XmlNode[]): XmlNode[] {
  return children(root(document, "Relationships"));
}

function relationshipTarget(from: string, relationship: XmlNode | undefined): string | undefined {
  const target = attr(relationship, "Target");
  if (!target || attr(relationship, "TargetMode") === "External") return undefined;
  return target.startsWith("/") ? target.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
}

function relTarget(parts: Parts, from: string, idOrType: string): string | undefined {
  const rel = relNodes(optionalRelationships(parts, from)).find((node) =>
    attr(node, "Id") === idOrType || attr(node, "Type") === `${DOC_REL_NS}/${idOrType}`);
  return relationshipTarget(from, rel);
}

function nextRelationshipId(rels: XmlNode[], reserved = new Set<string>()): string {
  const used = new Set(rels.map((rel) => attr(rel, "Id")));
  let n = 1;
  while (used.has(`rId${n}`) || reserved.has(`rId${n}`)) n++;
  const result = `rId${n}`;
  reserved.add(result);
  return result;
}

function addType(parts: Parts, part: string, type: string): void {
  const doc = parsePart(parts, TYPES);
  const types = root(doc, "Types");
  const extension = path.posix.extname(part).slice(1);
  if (children(types).some((node) => attr(node, "PartName") === `/${part}`
      || (attr(node, "Extension") === extension && attr(node, "ContentType") === type))) return;
  children(types).push(x("Override", [], { PartName: `/${part}`, ContentType: type }));
  writePart(parts, TYPES, doc);
}

function commonSlideData(doc: XmlNode[], rootName = "p:sld"): XmlNode {
  const data = get(root(doc, rootName), "p:cSld");
  if (!data) throw new Error(`missing p:cSld in ${rootName}`);
  return data;
}

function shapeTree(doc: XmlNode[], rootName = "p:sld"): XmlNode {
  const shapeTree = get(commonSlideData(doc, rootName), "p:spTree");
  if (!shapeTree) throw new Error(`missing p:spTree in ${rootName}`);
  return shapeTree;
}

const shapes = (tree: XmlNode) => children(tree).filter((node) => SHAPE_TAGS.has(tag(node)));
const nonvisual = (shape: XmlNode) => children(shape).find((node) => OBJECT_NV_TAGS.has(tag(node)));
const nativeObjectId = (shape: XmlNode) => attr(get(nonvisual(shape), "p:cNvPr"), "id") ?? "";
const placeholderType = (shape: XmlNode) => attr(get(nonvisual(shape), "p:nvPr", "p:ph"), "type");

function slideList(document: XmlNode[]): XmlNode {
  const result = get(root(document, "p:presentation"), "p:sldIdLst");
  if (!result) throw new Error("presentation has no slide list");
  return result;
}

function colorBackground(data: XmlNode, bg: unknown): void {
  if (bg === undefined) {
    replaceChildren(data, (node) => tag(node) === "p:bg", []);
    return;
  }
  const value = record(bg, "background");
  if (value.image !== undefined) throw new UnsupportedDirectCapability("image backgrounds");
  const fragment = x("p:bg", [x("p:bgPr", [x("a:solidFill", [colorNode(value.color)]), x("a:effectLst")])]);
  const existing = get(data, "p:bg");
  if (existing) replaceChildren(data, (node) => tag(node) === "p:bg", [fragment]);
  else children(data).unshift(fragment);
}

function nativeNotesDoc(): XmlNode[] {
  return parseXml(`${XML_HEADER}<p:notes xmlns:p="${DRAWING_NAMESPACES["xmlns:p"]}" xmlns:a="${DRAWING_NAMESPACES["xmlns:a"]}"><p:cSld><p:spTree>` +
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
    '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>' +
    '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>');
}

function notesBody(doc: XmlNode[]): XmlNode {
  const shape = shapes(shapeTree(doc, "p:notes")).find((s) => placeholderType(s) === "body");
  const body = get(shape, "p:txBody");
  if (!body) throw new UnsupportedDirectCapability("notes without an editable body placeholder");
  return body;
}

function writeNotes(parts: Parts, slide: string, value: unknown): void {
  const text = value === undefined ? "" : stringValue(value, "notes");
  const existing = relTarget(parts, slide, "notesSlide");
  if (!existing && !text) return;
  let n = 1;
  while (parts[`ppt/notesSlides/notesSlide${n}.xml`]) n++;
  const part = existing ?? `ppt/notesSlides/notesSlide${n}.xml`;
  const doc = existing ? parsePart(parts, part) : nativeNotesDoc();
  if (!existing) {
    const relDoc = optionalRelationships(parts, slide);
    const relationships = relNodes(relDoc);
    const notesMaster = relTarget(parts, PRESENTATION, "notesMaster");
    if (!notesMaster) throw new UnsupportedDirectCapability("adding notes without a notes master");
    const target = path.posix.relative(path.posix.dirname(slide), part);
    relationships.push(relationshipXml({ id: nextRelationshipId(relationships), type: `${DOC_REL_NS}/notesSlide`, target }));
    writePart(parts, relsPath(slide), relDoc);
    const notesRels = optionalRelationships(parts, part);
    relNodes(notesRels).push(
      relationshipXml({ id: "rId1", type: `${DOC_REL_NS}/notesMaster`, target: path.posix.relative(path.posix.dirname(part), notesMaster) }),
      relationshipXml({ id: "rId2", type: `${DOC_REL_NS}/slide`, target: path.posix.relative(path.posix.dirname(part), slide) }),
    );
    writePart(parts, relsPath(part), notesRels);
    addType(parts, part, `${CONTENT_PREFIX}notesSlide+xml`);
  }
  setParagraphs(notesBody(doc), text.split("\n").map((line) => ({ runs: [{ text: line }] })));
  writePart(parts, part, doc);
}

function textPreview(view: DirectElementView): string | null {
  const paragraphs = view.paragraphs as Fields[] | undefined;
  const runs = paragraphs?.[0]?.runs as Fields[] | undefined;
  return typeof runs?.[0]?.text === "string" ? runs[0].text.slice(0, 80) : null;
}

function sourcePartForRelationships(relPart: string): string | undefined {
  if (relPart === "_rels/.rels") return "";
  const match = /^(.*)\/_rels\/([^/]+)\.rels$/.exec(relPart);
  if (match) return `${match[1]}/${match[2]}`;
  return undefined;
}

/** Remove only newly orphaned descendants of the deleted slide. */
function removeUnreferenced(parts: Parts, slidePart: string): void {
  const reachable = (initial: string) => {
    const reached = new Set<string>();
    const visit = (part: string) => {
      if (reached.has(part)) return;
      reached.add(part);
      const relationshipPart = part ? relsPath(part) : "_rels/.rels";
      if (!parts[relationshipPart]) return;
      for (const rel of relNodes(parsePart(parts, relationshipPart))) {
        const target = relationshipTarget(part, rel);
        if (target) visit(target);
      }
    };
    visit(initial);
    return reached;
  };
  const orphans = reachable(slidePart);
  const live = reachable("");
  // References in package parts outside these subgraphs are preserved too.
  for (const filename of Object.keys(parts)) {
    const part = sourcePartForRelationships(filename);
    if (!part || orphans.has(part)) continue;
    for (const target of reachable(part)) live.add(target);
  }
  const removed = new Set([...orphans].filter((part) => !live.has(part)));
  for (const part of removed) {
    delete parts[part];
    delete parts[relsPath(part)];
  }
  const types = parsePart(parts, TYPES);
  replaceChildren(root(types, "Types"), (node) => removed.has(attr(node, "PartName")?.slice(1) ?? ""), []);
  writePart(parts, TYPES, types);
}

/** A PPTX parts editor. Identity aliases are the only slide-level sidecar state. */
export class DirectDeck {
  private parts: Parts;
  private identity: Record<string, SlideIdentity> = {};
  private readonly layouts: Layout[];
  private nextSlideId = 256;
  private readonly assignedIds = new Set<string>();

  constructor(bytes: Uint8Array, seed: DirectSeed = {}) {
    this.parts = unzipSync(bytes);
    const presentationSize = get(root(parsePart(this.parts, PRESENTATION), "p:presentation"), "p:sldSz");
    if (attr(presentationSize, "cx") !== "12192000" || attr(presentationSize, "cy") !== "6858000") {
      throw new UnsupportedDirectCapability("slide sizes outside the Carpenter 1280×720 seed");
    }
    const master = relTarget(this.parts, PRESENTATION, "slideMaster");
    const layoutIds = master ? get(root(parsePart(this.parts, master), "p:sldMaster"), "p:sldLayoutIdLst") : undefined;
    this.layouts = (layoutIds ? children(layoutIds) : []).flatMap((node, index) => {
      const part = relTarget(this.parts, master!, attr(node, "r:id") ?? "");
      if (!part) return [];
      const layout = parsePart(this.parts, part);
      const name = attr(commonSlideData(layout, "p:sldLayout"), "name") ?? `Layout ${index + 1}`;
      const slots = seed.layouts?.[index]?.slots ?? this.layoutShapes(part).map((shape) => attr(get(nonvisual(shape), "p:cNvPr"), "name") ?? "");
      return [{ part, id: seed.layouts?.[index]?.id ?? name, name, slots }];
    });
    this.nativeSlides().forEach(({ nativeId, part }, index) => {
      const original = seed.slides?.[index];
      const id = original?.id ?? `s${index + 1}`;
      this.takeId(id);
      const nativeShapes = shapes(shapeTree(parsePart(this.parts, part)));
      if (original?.elements && original.elements.length !== nativeShapes.length) {
        throw new UnsupportedDirectCapability(`seeding object aliases for ${id} with lowered or missing elements`);
      }
      const objects: Record<string, ElementIdentity> = {};
      for (const [shapeIndex, shape] of nativeShapes.entries()) {
        const objectId = nativeObjectId(shape);
        const alias = original?.elements?.[shapeIndex] ?? { id: `${id}.object-${objectId}` };
        this.takeId(alias.id);
        objects[objectId] = { ...alias };
      }
      this.identity[nativeId] = { id, objects, nextObjectId: Math.max(1, ...Object.keys(objects).map(Number)) + 1 };
      this.nextSlideId = Math.max(this.nextSlideId, nativeId + 1);
    });
  }

  bytes(): Uint8Array {
    // Explicit timestamps keep a serialization of unchanged parts byte-stable.
    const parts: Zippable = {};
    for (const [name, bytes] of Object.entries(this.parts)) parts[name] = [bytes, { mtime: new Date(2000, 0, 1) }];
    return zipSync(parts);
  }

  private takeId(id: string): void {
    if (!/^[a-z][\w.-]*$/i.test(id) || this.assignedIds.has(id)) throw new Error(`invalid or previously assigned id: ${id}`);
    this.assignedIds.add(id);
  }

  private allocateId(prefix: string): string {
    let i = 1;
    while (this.assignedIds.has(`${prefix}${i}`)) i++;
    const id = `${prefix}${i}`;
    this.takeId(id);
    return id;
  }

  private layoutShapes(part: string): XmlNode[] {
    return shapes(shapeTree(parsePart(this.parts, part), "p:sldLayout"));
  }

  private nativeSlides(): Omit<SlideRef, "identity">[] {
    const doc = parsePart(this.parts, PRESENTATION);
    const relationships = relNodes(optionalRelationships(this.parts, PRESENTATION));
    return children(slideList(doc)).filter((node) => tag(node) === "p:sldId").map((node) => {
      const nativeId = Number(attr(node, "id"));
      const relationship = attr(node, "r:id") ?? "";
      const part = relationshipTarget(PRESENTATION, relationships.find((entry) => attr(entry, "Id") === relationship));
      if (!Number.isInteger(nativeId) || !part || !this.parts[part]) throw new Error("invalid presentation slide relationship");
      return { nativeId, relationship, part };
    });
  }

  private resolve(ref: Ref): SlideRef {
    const slides = this.nativeSlides();
    const item = typeof ref === "number" ? slides[ref - 1] : slides.find((slide) => this.identity[slide.nativeId]?.id === ref);
    const identity = item && this.identity[item.nativeId];
    if (!item || !identity) throw new Error(`slide not found: ${JSON.stringify(ref)}`);
    return { ...item, identity };
  }

  resolveId(ref: Ref): string {
    return this.resolve(ref).identity.id;
  }

  slideIds(): string[] {
    return this.nativeSlides().map((slide) => this.identity[slide.nativeId]!.id);
  }

  private mutate<T>(operation: () => T): T {
    const before = this.parts;
    const identities = this.identity;
    const assignedIds = new Set(this.assignedIds);
    const nextSlideId = this.nextSlideId;
    this.parts = { ...before };
    this.identity = structuredClone(identities);
    try {
      return operation();
    } catch (error) {
      this.parts = before;
      this.identity = identities;
      this.assignedIds.clear();
      for (const id of assignedIds) this.assignedIds.add(id);
      this.nextSlideId = nextSlideId;
      throw error;
    }
  }

  private viewObject(shape: XmlNode, slide: SlideRef): DirectElementView {
    const objectId = nativeObjectId(shape);
    const meta = slide.identity.objects[objectId] ?? { id: `${slide.identity.id}.object-${objectId}` };
    const counterpart = { ...meta, ...(nativeBox(shape) && { box: nativeBox(shape) }) };
    const text = get(shape, "p:txBody");
    const role = meta.role ?? placeholderType(shape);
    if (text) return {
      ...counterpart, type: "text", ...(role && { role }),
      paragraphs: readParagraphs(text), ...(readAlignment(text) && { vAlign: readAlignment(text) }),
    };
    if (tag(shape) === "p:graphicFrame") {
      const data = readNativeDataFrame(serializeXml([shape]), (part) => this.parts[part],
        (id) => relTarget(this.parts, slide.part, id));
      if (data && typeof data.type === "string") return { ...data, ...counterpart, type: data.type };
    }
    if (tag(shape) === "p:cxnSp" || tag(shape) === "p:sp") {
      const preset = attr(get(shape, "p:spPr", "a:prstGeom"), "prst");
      return { ...counterpart, type: "shape", ...(preset && { shape: preset }) };
    }
    return { ...counterpart, type: tag(shape) === "p:pic" ? "image" : "unsupported-native-object" };
  }

  readSlide(ref: Ref): DirectSlideView {
    const slide = this.resolve(ref);
    const doc = parsePart(this.parts, slide.part);
    const data = commonSlideData(doc);
    const notesPart = relTarget(this.parts, slide.part, "notesSlide");
    const notes = notesPart ? readParagraphs(notesBody(parsePart(this.parts, notesPart)))
      .map((p) => ((p.runs ?? []) as Fields[]).map((r) => r.text).join("")).join("\n") : undefined;
    const layoutPart = relTarget(this.parts, slide.part, "slideLayout");
    const layout = this.layouts.find((candidate) => candidate.part === layoutPart);
    const color = readColor(get(data, "p:bg", "p:bgPr"));
    const name = attr(data, "name");
    return {
      id: slide.identity.id, ...(name && { name }), ...(layout && { layout: layout.id }), ...(notes && { notes }),
      ...(color && { bg: { color } }), elements: shapes(shapeTree(doc)).map((shape) => this.viewObject(shape, slide)),
    };
  }

  readDeck() {
    const master = relTarget(this.parts, PRESENTATION, "slideMaster");
    const themePart = master && relTarget(this.parts, master, "theme");
    const theme = themePart ? attr(root(parsePart(this.parts, themePart), "a:theme"), "name") : undefined;
    const title = this.parts["docProps/core.xml"] ? xmlText(get(root(parsePart(this.parts, "docProps/core.xml"), "cp:coreProperties"), "dc:title")) : "";
    return {
      title, theme: theme ?? "default", furniture: null,
      layouts: this.layouts.map(({ id, name, slots }) => ({ id, name, slots })),
      slides: this.nativeSlides().map((_, index) => {
        const { id, name, layout, elements } = this.readSlide(index + 1);
        return { pg: index + 1, id, name: name ?? null, layout: layout ?? null, transition: null, elements: elements.map((object) => ({
          id: object.id, type: object.type, role: object.role ?? null, slot: object.slot ?? null, shape: object.shape ?? null, text: textPreview(object),
        })) };
      }),
    };
  }

  private addText(slide: SlideRef, tree: XmlNode, layout: Layout | undefined, element: Fields, index: number, replace: boolean): void {
    if (element.type !== "text") throw new UnsupportedDirectCapability(`patch creation of ${String(element.type)} objects`);
    const objects = shapes(tree);
    const existing = objects[index];
    const previousNativeId = existing && nativeObjectId(existing);
    const previousIdentity = previousNativeId ? slide.identity.objects[previousNativeId] : undefined;
    const id = stringValue(element.id, "element.id");
    if (!(replace && previousIdentity?.id === id)) this.takeId(id);
    const nativeId = replace && previousNativeId ? Number(previousNativeId) : slide.identity.nextObjectId++;
    const slot = typeof element.slot === "string" ? element.slot : undefined;
    const placeholderIndex = slot && layout ? layout.slots.indexOf(slot) : -1;
    const placeholder = layout && placeholderIndex >= 0 ? this.layoutShapes(layout.part)[placeholderIndex] : undefined;
    if (slot && !placeholder) throw new Error(`unknown placeholder slot: ${slot}`);
    const node = makeTextShape(element, nativeId, placeholder);
    slide.identity.objects[nativeId] = {
      id, ...(typeof element.role === "string" && { role: element.role }), ...(slot && { slot }),
    };
    const treeNodes = children(tree);
    const target = existing ? treeNodes.indexOf(existing) : treeNodes.length;
    treeNodes.splice(target, existing ? 1 : 0, node);
  }

  patchSlide(ref: Ref, ops: readonly DirectPatch[]): string {
    return this.mutate(() => {
      if (!Array.isArray(ops) || !ops.length) throw new Error("provide at least one patch operation");
      const slide = this.resolve(ref);
      const doc = parsePart(this.parts, slide.part);
      const tree = shapeTree(doc);
      const data = commonSlideData(doc);
      const layout = this.layouts.find((entry) => entry.part === relTarget(this.parts, slide.part, "slideLayout"));
      for (const op of ops as readonly DirectPatch[]) {
        if (!["add", "replace", "remove"].includes(op.op) || typeof op.path !== "string") throw new Error("invalid patch operation");
        const [empty, subject, target, field, ...rest] = op.path.split("/");
        if (empty !== "") throw new Error("patch paths must be absolute");
        const value = op.op === "remove" ? undefined : op.value;
        if (subject === "notes" && target === undefined) {
          writeNotes(this.parts, slide.part, value);
          continue;
        }
        if (subject === "bg" && target === undefined) {
          colorBackground(data, value);
          continue;
        }
        if (subject === "name" && target === undefined) {
          if (value === undefined) delete attrs(data).name;
          else (data[":@"] ??= {}).name = stringValue(value, "slide name");
          continue;
        }
        if (subject !== "elements" || !target || (target !== "-" && !/^(0|[1-9]\d*)$/.test(target))) {
          throw new UnsupportedDirectCapability(`patch path ${op.path}`);
        }
        const objects = shapes(tree);
        const index = target === "-" ? objects.length : Number(target);
        const shape = objects[index];
        if (field === undefined) {
          if (op.op === "remove") {
            if (!shape) throw new Error(`element not found: ${target}`);
            children(tree).splice(children(tree).indexOf(shape), 1);
            delete slide.identity.objects[nativeObjectId(shape)];
          } else {
            if (index > objects.length || (!shape && op.op === "replace")) throw new Error(`element not found: ${target}`);
            // Carpenter's patch gate replaces at an existing index for both add and replace.
            this.addText(slide, tree, layout, record(value, "slide element"), index, shape !== undefined);
          }
          continue;
        }
        if (!shape) throw new Error(`element not found: ${target}`);
        const subpath = { ...op, path: `/${field}${rest.length ? `/${rest.join("/")}` : ""}` };
        if (field === "box") {
          const oldBox = nativeBox(shape);
          if (!oldBox) throw new UnsupportedDirectCapability("geometry edit on a shape without a transform");
          const patch = applyPatch({ box: oldBox }, subpath) as { box?: unknown };
          updateBox(shape, boxValue(patch.box, tag(shape) === "p:cxnSp" ? 0 : undefined));
          continue;
        }
        if (field === "role" && !rest.length) {
          const identity = slide.identity.objects[nativeObjectId(shape)]!;
          if (value === undefined) delete identity.role;
          else identity.role = stringValue(value, "role");
          continue;
        }
        const body = get(shape, "p:txBody");
        if (field === "vAlign" && body && !rest.length) {
          writeAlignment(body, value);
          continue;
        }
        if (field === "paragraphs" && body) {
          const [p, runs, r, property] = rest;
          if (p && r && /^\d+$/.test(p) && /^\d+$/.test(r) && runs === "runs" && property === "text" && rest.length === 4) {
            const paragraph = children(body).filter((item) => tag(item) === "a:p")[Number(p)];
            const run = paragraph && children(paragraph).filter((item) => tag(item) === "a:r")[Number(r)];
            const text = get(run, "a:t");
            if (!text || value === undefined) throw new Error("target text run does not exist or has no replacement text");
            setText(text, stringValue(value, "text"));
          } else {
            if (rest.some((token) => !/^(\d+|-|runs|text|size|font|color|bold|italic|underline|align|bullet|level|spaceBefore|spaceAfter)$/.test(token))) {
              throw new UnsupportedDirectCapability(`text patch path ${op.path}`);
            }
            const patch = applyPatch({ paragraphs: readParagraphs(body) }, subpath) as { paragraphs?: unknown };
            setParagraphs(body, patch.paragraphs ?? []);
          }
          continue;
        }
        throw new UnsupportedDirectCapability(`patch path ${op.path}`);
      }
      writePart(this.parts, slide.part, doc);
      return slide.identity.id;
    });
  }

  addSlide(args: { layout?: string; title?: string; slide?: Record<string, unknown> }): string {
    return this.mutate(() => {
      if (args.slide === undefined && args.layout === undefined && args.title === undefined) {
        throw new Error("provide layout/title or a slide object");
      }
      const description = args.slide === undefined ? undefined : record(args.slide, "slide");
      if (description && Object.keys(description).some((key) => !["id", "name", "layout", "bg", "notes", "elements"].includes(key))) {
        throw new UnsupportedDirectCapability("full-slide properties outside id, name, layout, background, notes and text elements");
      }
      const layoutId = description?.layout ?? args.layout ?? "title-body";
      const layout = this.layouts.find((entry) => entry.id === layoutId);
      if (!layout) throw new Error(`unknown layout id: ${String(layoutId)}`);
      const presentation = parsePart(this.parts, PRESENTATION);
      const relDoc = optionalRelationships(this.parts, PRESENTATION);
      const rels = relNodes(relDoc);
      const id = description ? stringValue(description.id, "slide id") : this.allocateId("s");
      if (description) this.takeId(id);
      const nativeId = this.nextSlideId++;
      let partIndex = nativeId - 255;
      while (this.parts[`ppt/slides/slide${partIndex}.xml`]) partIndex++;
      const part = `ppt/slides/slide${partIndex}.xml`;
      const relationship = nextRelationshipId(rels);
      const identity = { id, objects: {}, nextObjectId: 2 };
      this.identity[nativeId] = identity;
      const slide = { nativeId, part, relationship, identity };
      const doc = parseXml(`${XML_HEADER}<p:sld xmlns:p="${DRAWING_NAMESPACES["xmlns:p"]}" xmlns:a="${DRAWING_NAMESPACES["xmlns:a"]}" xmlns:r="${DRAWING_NAMESPACES["xmlns:r"]}">` +
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
        '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>');
      const tree = shapeTree(doc);
      if (description) {
        if (!Array.isArray(description.elements)) throw new Error("slide elements must be an array");
        for (const [index, element] of description.elements.entries()) this.addText(slide, tree, layout, record(element, "slide element"), index, false);
        if (description.name !== undefined) commonSlideData(doc)[":@"] = { name: stringValue(description.name, "slide name") };
      } else {
        for (const [index, placeholder] of this.layoutShapes(layout.part).entries()) {
          const role = placeholderType(placeholder);
          const slot = layout.slots[index];
          const box = nativeBox(placeholder);
          if (!role || role === "pic" || !slot || !box) continue;
          const title = (role === "title" || role === "ctrTitle") ? args.title : undefined;
          this.addText(slide, tree, layout, {
            id: `${id}.${slot}`, type: "text", role, slot, box, paragraphs: title ? [{ runs: [{ text: title }] }] : [],
          }, shapes(tree).length, false);
        }
      }
      if (description?.bg !== undefined) colorBackground(commonSlideData(doc), description.bg);
      else {
        const bg = get(commonSlideData(parsePart(this.parts, layout.part), "p:sldLayout"), "p:bg");
        if (bg) children(commonSlideData(doc)).unshift(structuredClone(bg));
      }
      writePart(this.parts, part, doc);
      addType(this.parts, part, `${CONTENT_PREFIX}slide+xml`);
      const slideRels = optionalRelationships(this.parts, part);
      relNodes(slideRels).push(relationshipXml({ id: "rId1", type: `${DOC_REL_NS}/slideLayout`,
        target: path.posix.relative(path.posix.dirname(part), layout.part) }));
      writePart(this.parts, relsPath(part), slideRels);
      if (description?.notes !== undefined) writeNotes(this.parts, part, description.notes);
      rels.push(relationshipXml({ id: relationship, type: `${DOC_REL_NS}/slide`,
        target: path.posix.relative(path.posix.dirname(PRESENTATION), part) }));
      children(slideList(presentation)).push(x("p:sldId", [], { id: String(nativeId), "r:id": relationship }));
      writePart(this.parts, PRESENTATION, presentation);
      writePart(this.parts, relsPath(PRESENTATION), relDoc);
      return id;
    });
  }

  deleteSlide(ref: Ref): string {
    return this.mutate(() => {
      const slide = this.resolve(ref);
      const presentation = parsePart(this.parts, PRESENTATION);
      const list = slideList(presentation);
      if (this.nativeSlides().length <= 1) throw new Error("a deck needs at least one slide");
      replaceChildren(list, (record) => attr(record, "r:id") === slide.relationship, []);
      const doc = optionalRelationships(this.parts, PRESENTATION);
      replaceChildren(root(doc, "Relationships"), (record) => attr(record, "Id") === slide.relationship, []);
      writePart(this.parts, PRESENTATION, presentation);
      writePart(this.parts, relsPath(PRESENTATION), doc);
      removeUnreferenced(this.parts, slide.part);
      delete this.identity[slide.nativeId];
      return slide.identity.id;
    });
  }

  reorderSlides(ids: string[]): void {
    this.mutate(() => {
      const slides = this.nativeSlides();
      if (!Array.isArray(ids) || ids.length !== slides.length || new Set(ids).size !== slides.length) {
        throw new Error("order must list every slide id exactly once");
      }
      const doc = parsePart(this.parts, PRESENTATION);
      const list = slideList(doc);
      const byId = new Map(children(list).map((node) => [attr(node, "r:id"), node]));
      const order = ids.map((id) => byId.get(this.resolve(id).relationship)!);
      replaceChildren(list, (node) => tag(node) === "p:sldId", order);
      writePart(this.parts, PRESENTATION, doc);
    });
  }

  setBg(ref: Ref, bg: unknown): string {
    return this.patchSlide(ref, [{ op: "replace", path: "/bg", value: bg }]);
  }

  addNativeFrame(ref: Ref, factory: FrameFactory): string {
    return this.mutate(() => {
      const slide = this.resolve(ref);
      const doc = parsePart(this.parts, slide.part);
      const relDoc = optionalRelationships(this.parts, slide.part);
      const rels = relNodes(relDoc);
      const reserved = new Set<string>();
      const objectId = slide.identity.nextObjectId++;
      const result = factory({
        slidePart: slide.part, objectId,
        relationshipId: () => nextRelationshipId(rels, reserved),
        hasPart: (part) => Object.hasOwn(this.parts, part),
        addPart: (part, content, type) => {
          if (Object.hasOwn(this.parts, part)) throw new Error(`part already exists: ${part}`);
          this.parts[part] = typeof content === "string" ? strToU8(content) : content;
          addType(this.parts, part, type);
        },
        addRelationship: (relationship) => {
          if (rels.some((entry) => attr(entry, "Id") === relationship.id)) throw new Error(`relationship already exists: ${relationship.id}`);
          rels.push(relationshipXml(relationship));
        },
      });
      const frame = root(parseXml(typeof result === "string" ? result : result.xml), "p:graphicFrame");
      if (nativeObjectId(frame) !== String(objectId)) throw new Error("new frame must use allocated object id");
      const meta: { idPrefix?: string; role?: string } = typeof result === "string" ? {} : result;
      const id = this.allocateId(`${meta.idPrefix ?? "frame"}-`);
      slide.identity.objects[objectId] = { id, ...(meta.role && { role: meta.role }) };
      children(shapeTree(doc)).push(frame);
      writePart(this.parts, slide.part, doc);
      writePart(this.parts, relsPath(slide.part), relDoc);
      return id;
    });
  }
}
