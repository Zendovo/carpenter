import {
  DEFAULT_LAYOUTS,
  DEFAULT_LAYOUT_ID,
  DEFAULT_THEME,
  effectiveBackground,
  furnitureElements,
  isDarkColor,
  isDiagram,
  pictureMaskPaths,
  resolveComposition,
  resolveDiagram,
  resolveMaskedShape,
  type ChartElement,
  type DeckBundle,
  type Element,
  type EffectiveBackground,
  type Layout,
  type LayoutSlot,
  type Paragraph,
  type Run,
  type SlotStyle,
  type TextElement,
  type ImageElement,
  type Theme,
  type Transition,
} from "@carpenter/dialect";
import { zipSync, type Zippable } from "fflate";
import { emu, cpt, esc, hex, imageSize, rel, relsXml, RT, NS } from "./xml.js";
import { chartRels, chartWorkbook, chartXml, graphicFrameXml } from "./chart.js";
import { pathGeometryXml, shapeXml } from "./shape.js";
import { tableXml } from "./table.js";
import {
  fillXml,
  slideLayoutRels,
  slideLayoutXml,
  slideMasterRels,
  slideMasterXml,
  themeXml,
} from "./theme-build.js";
import { notesMaster1Xml, notesMaster1Rels } from "./theme.js";

export interface Asset {
  bytes: Uint8Array;
  mime: string;
  w?: number;
  h?: number;
}

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const P = `xmlns:p="${NS.p}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"`;

function cropToCover(bw: number, bh: number, iw: number, ih: number): string {
  const ba = bw / bh, ia = iw / ih;
  const pct = (f: number) => Math.round(((1 - f) / 2) * 100000);
  if (ia > ba) { const c = pct(ba / ia); return `<a:srcRect l="${c}" r="${c}"/>`; }
  if (ia < ba) { const c = pct(ia / ba); return `<a:srcRect t="${c}" b="${c}"/>`; }
  return "";
}

function containBox(box: ImageElement["box"], iw: number, ih: number) {
  const s = Math.min(box.w / iw, box.h / ih);
  const nw = iw * s, nh = ih * s;
  return { x: box.x + (box.w - nw) / 2, y: box.y + (box.h - nh) / 2, w: nw, h: nh };
}

const ALIGN: Record<string, string> = { left: "l", center: "ctr", right: "r", justify: "just" };
const ANCHOR: Record<string, string> = { top: "t", middle: "ctr", bottom: "b" };

function bulletXml(p: Paragraph): string {
  switch (p.bullet ?? "none") {
    case "none": return `<a:buNone/>`;
    case "dot": return `<a:buFont typeface="Arial"/><a:buChar char="•"/>`;
    case "dash": return `<a:buFont typeface="Arial"/><a:buChar char="–"/>`;
    case "number": return `<a:buFont typeface="Arial"/><a:buAutoNum type="arabicPeriod"/>`;
  }
}

function paragraphXml(p: Paragraph, theme: Theme, slot?: SlotStyle): string {
  const lvl = p.level ?? 0;
  const bulleted = (p.bullet ?? "none") !== "none";
  const align = p.align ?? slot?.align;
  const attrs = [
    align ? `algn="${ALIGN[align]}"` : "",
    `lvl="${lvl}"`,
    bulleted ? `marL="${342900 * (lvl + 1)}" indent="-342900"` : "",
  ].filter(Boolean).join(" ");
  const spc = (v?: number, tag?: string) =>
    v === undefined ? "" : `<a:${tag}><a:spcPts val="${cpt(v)}"/></a:${tag}>`;
  return `<a:p><a:pPr ${attrs}>${spc(p.spaceBefore, "spcBef")}${spc(p.spaceAfter, "spcAft")}${bulletXml(p)}</a:pPr>${p.runs.map((r) => runXml(r, theme, slot)).join("")}</a:p>`;
}

function runXml(r: Run, theme: Theme, slot?: SlotStyle): string {
  const color = r.color ?? slot?.color;
  const size = r.size ?? slot?.size;
  const bold = r.bold ?? slot?.bold;
  const italic = r.italic ?? slot?.italic;
  const font = r.font ?? slot?.font;
  const attrs = [
    bold ? ` b="1"` : "",
    italic ? ` i="1"` : "",
    r.underline ? ` u="sng"` : "",
    size !== undefined ? ` sz="${cpt(size)}"` : "",
  ].join("");
  const fill = color ? `<a:solidFill>${fillXml(color, theme)}</a:solidFill>` : "";
  const typeface = font === "major" ? "+mj-lt" : !font || font === "minor" ? "+mn-lt" : font;
  const latin = `<a:latin typeface="${esc(typeface)}"/>`;
  return `<a:r><a:rPr lang="en-US"${attrs}>${fill}${latin}</a:rPr><a:t>${esc(r.text)}</a:t></a:r>`;
}

function textSp(el: TextElement, id: number, theme: Theme, slot?: LayoutSlot, flush = false): string {
  const style = slot?.style;
  const anchor = ANCHOR[el.vAlign ?? style?.vAlign ?? "top"];
  const nvPr = slot
    ? `<p:nvPr><p:ph type="${slot.placeholder}"${slot.idx !== undefined ? ` idx="${slot.idx}"` : ""}/></p:nvPr>`
    : `<p:nvPr/>`;
  const cNvSpPr = slot
    ? `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>`
    : `<p:cNvSpPr txBox="1"/>`;
  const paragraphs = el.paragraphs.length
    ? el.paragraphs.map((p) => paragraphXml(p, theme, style)).join("")
    : `<a:p/>`;
  const insets = flush ? ' lIns="0" tIns="0" rIns="0" bIns="0"' : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(slot?.id ?? `TextBox ${id - 1}`)}"/>${cNvSpPr}${nvPr}</p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${emu(el.box.x)}" y="${emu(el.box.y)}"/><a:ext cx="${emu(el.box.w)}" cy="${emu(el.box.h)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" rtlCol="0" anchor="${anchor}"${insets}/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

function picXml(el: ImageElement, id: number, rId: string, asset: Asset, slot?: LayoutSlot): string {
  let box = el.box;
  let srcRect = "";
  if (el.fit === "contain" && asset.w && asset.h) {
    box = containBox(el.box, asset.w, asset.h);
  } else if (el.fit === "cover" && asset.w && asset.h) {
    srcRect = cropToCover(el.box.w, el.box.h, asset.w, asset.h);
  }
  const ph = slot
    ? `<p:ph type="pic"${slot.idx !== undefined ? ` idx="${slot.idx}"` : ""}/>`
    : "";
  const mask = el.mask && pictureMaskPaths(el.mask, el.box, box);
  if (mask && !mask.length) return "";
  const geometry = mask ? pathGeometryXml(mask, box) : `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id - 1}"${el.alt ? ` descr="${esc(el.alt)}"` : ""}/>` +
    `<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr>${ph}</p:nvPr></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rId}"/>${srcRect}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${emu(box.x)}" y="${emu(box.y)}"/><a:ext cx="${emu(box.w)}" cy="${emu(box.h)}"/></a:xfrm>` +
    `${geometry}</p:spPr></p:pic>`;
}

function bgXml(bg: EffectiveBackground, rId: string | null, asset: Asset | null, theme: Theme): string {
  if (bg.image && rId && asset) {
    const srcRect = bg.fit === "cover" && asset.w && asset.h ? cropToCover(1280, 720, asset.w, asset.h) : "";
    return `<p:bg><p:bgPr><a:blipFill rotWithShape="1"><a:blip r:embed="${rId}"/>${srcRect}<a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
  }
  const fill = bg.themeDefault
    ? `<a:schemeClr val="bg1"/>`
    : fillXml(bg.themeColor ?? bg.color, theme);
  return `<p:bg><p:bgPr><a:solidFill>${fill}</a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
}

function transitionXml(t: Transition | undefined): string {
  if (!t || t.type === "none") return "";
  const duration = t.duration ?? 500;
  const spd = duration < 350 ? "fast" : duration > 700 ? "slow" : "med";
  const dir = { left: "l", right: "r", up: "u", down: "d" }[t.direction ?? "left"];
  const inner =
    t.type === "fade" ? "<p:fade/>" :
    t.type === "push" ? `<p:push dir="${dir}"/>` :
    t.type === "wipe" ? `<p:wipe dir="${dir}"/>` :
    "<p:zoom/>";
  return `<p:transition spd="${spd}" advClick="1">${inner}</p:transition>`;
}

function notesSlideXml(notes: string): string {
  return `${XML}<p:notes ${P}><p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>` +
    `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${esc(notes)}</a:t></a:r></a:p></p:txBody></p:sp>` +
    `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

function coreXml(title: string | undefined, author: string | undefined): string {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return `${XML}<cp:coreProperties xmlns:cp="${NS.c}" xmlns:dc="http://purl.org/dc/elements/1.1/" ` +
    `xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${esc(title ?? "")}</dc:title><dc:creator>${esc(author ?? "Carpenter")}</dc:creator>` +
    `<cp:lastModifiedBy>${esc(author ?? "Carpenter")}</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}

export function writeDeck(bundle: DeckBundle, assets: Map<string, Asset>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Record<string, Uint8Array> = {};
  const set = (path: string, xml: string) => { parts[path] = enc.encode(xml); };

  const theme: Theme = bundle.manifest.theme ?? DEFAULT_THEME;
  const layouts: Layout[] =
    bundle.manifest.layouts && bundle.manifest.layouts.length > 0
      ? bundle.manifest.layouts
      : DEFAULT_LAYOUTS;
  const layoutIndex = (slide: { layout?: string }): number => {
    const exact = layouts.findIndex((l) => l.id === slide.layout);
    if (exact >= 0) return exact;
    const fallback = layouts.findIndex((l) => l.id === DEFAULT_LAYOUT_ID);
    return fallback >= 0 ? fallback : 0;
  };

  const mediaParts: { src: string; path: string; asset: Asset }[] = [];
  const mediaFor = (src: string): { path: string; asset: Asset } | null => {
    const asset = assets.get(src);
    if (!asset) return null;
    const existing = mediaParts.find((m) => m.src === src);
    if (existing) return existing;
    const ext = EXT[asset.mime] ?? "png";
    const m = { src, path: `ppt/media/image${mediaParts.length + 1}.${ext}`, asset };
    mediaParts.push(m);
    return m;
  };

  const slideXmls: string[] = [];
  const slideRels: string[] = [];
  const notesXmls: string[] = [];
  const notesRels: string[] = [];
  const chartParts: { el: ChartElement; index: number; dark: boolean; bg: string }[] = [];

  bundle.slideDocs.forEach((sd, slideIdx) => {
    const slide = sd.doc;
    const layoutIdx = layoutIndex(slide);
    const layout = layouts[layoutIdx];
    const slotFor = (slotId?: string): LayoutSlot | undefined =>
      slotId ? layout?.slots.find((s) => s.id === slotId) : undefined;

    let relEntries = [rel("rId1", RT.slideLayout, `../slideLayouts/slideLayout${layoutIdx + 1}.xml`)];
    let nextRel = 2;
    let shapeId = 2;
    const alloc = (src: string): { rId: string; asset: Asset | null } => {
      const m = mediaFor(src);
      if (!m) return { rId: "", asset: null };
      const rId = `rId${nextRel++}`;
      relEntries.push(rel(rId, RT.image, `../media/${m.path.split("/").pop()}`));
      return { rId, asset: m.asset };
    };

    const background = effectiveBackground(bundle.manifest, slide);
    const chartBg = background.color;
    const chartDark = isDarkColor(chartBg);
    const r = background.image ? alloc(background.image) : null;
    const bg = bgXml(background, r?.rId ?? null, r?.asset ?? null, theme);

    function elementXml(el: Element): string {
      if (el.type === "text") return textSp(el, shapeId++, theme, slotFor(el.slot));
      if (el.type === "chart") {
        const index = chartParts.length + 1;
        const rId = `rId${nextRel++}`;
        relEntries.push(rel(rId, RT.chart, `../charts/chart${index}.xml`));
        chartParts.push({ el, index, dark: chartDark, bg: chartBg });
        return graphicFrameXml(el, shapeId++, rId, slotFor(el.slot));
      }
      if (el.type === "shape") return resolveMaskedShape(el).map((shape) => shapeXml(shape, shapeId++, theme)).join("");
      if (el.type === "table") return tableXml(el, shapeId++, theme);
      if (el.type === "composition") {
        const composition = resolveComposition(el);
        if ("error" in composition) throw new Error(`Composition '${el.id}': ${composition.error}`);
        const backdrop = composition.backdrop ? shapeXml(composition.backdrop, shapeId++, theme) : "";
        return backdrop + composition.children.map(elementXml).join("");
      }
      if (isDiagram(el)) {
        const diagram = resolveDiagram(el);
        if ("error" in diagram) throw new Error(`Diagram '${el.id}': ${diagram.error}`);
        return diagram.elements.map((child) => child.type === "shape"
          ? shapeXml(child, shapeId++, theme)
          : textSp(child, shapeId++, theme, undefined, true)).join("");
      }
      const { rId, asset } = alloc(el.src);
      if (!rId) return "";
      return picXml(el, shapeId++, rId, asset!, slotFor(el.slot));
    }
    const shapes = slide.elements.map(elementXml).join("");
    const furniture = furnitureElements(bundle.manifest, slide, slideIdx)
      .map((el) => textSp(el, shapeId++, theme))
      .join("");

    let hasNotes = false;
    if (slide.notes && slide.notes.trim()) {
      hasNotes = true;
      const rId = `rId${nextRel++}`;
      relEntries.push(rel(rId, RT.notesSlide, `../notesSlides/notesSlide${notesXmls.length + 1}.xml`));
      notesRels.push(relsXml([
        rel("rId1", RT.notesMaster, "../notesMasters/notesMaster1.xml"),
        rel("rId2", RT.slide, `../slides/slide${slideXmls.length + 1}.xml`),
      ]));
      notesXmls.push(notesSlideXml(slide.notes));
    }

    const cSldName = slide.name ? ` name="${esc(slide.name)}"` : "";
    const sld = `${XML}<p:sld ${P}><p:cSld${cSldName}>${bg}<p:spTree>` +
      `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
      shapes + furniture +
      `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${transitionXml(slide.transition)}</p:sld>`;

    slideXmls.push(sld);
    slideRels.push(relsXml(relEntries));
    void hasNotes;
  });

  const n = slideXmls.length;
  set("ppt/presentation.xml",
    `${XML}<p:presentation ${P} saveSubsetFonts="1">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>` +
    `<p:sldIdLst>${slideXmls.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${3 + i}"/>`).join("")}</p:sldIdLst>` +
    `<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>` +
    `<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr><a:lvl1pPr><a:defRPr sz="1500"/></a:lvl1pPr></p:defaultTextStyle>` +
    `</p:presentation>`);

  set("ppt/_rels/presentation.xml.rels", relsXml([
    rel("rId1", RT.slideMaster, "slideMasters/slideMaster1.xml"),
    rel("rId2", RT.notesMaster, "notesMasters/notesMaster1.xml"),
    ...slideXmls.map((_, i) => rel(`rId${3 + i}`, RT.slide, `slides/slide${i + 1}.xml`)),
  ]));

  slideXmls.forEach((xml, i) => {
    set(`ppt/slides/slide${i + 1}.xml`, xml);
    set(`ppt/slides/_rels/slide${i + 1}.xml.rels`, slideRels[i]!);
  });
  notesXmls.forEach((xml, i) => {
    set(`ppt/notesSlides/notesSlide${i + 1}.xml`, xml);
    set(`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`, notesRels[i]!);
  });

  for (const c of chartParts) {
    set(`ppt/charts/chart${c.index}.xml`, chartXml(c.el, c.dark, c.bg, theme));
    set(`ppt/charts/_rels/chart${c.index}.xml.rels`, chartRels(c.index));
    parts[`ppt/embeddings/Microsoft_Excel_Worksheet${c.index}.xlsx`] = chartWorkbook(c.el);
  }

  layouts.forEach((layout, i) => {
    set(`ppt/slideLayouts/slideLayout${i + 1}.xml`, slideLayoutXml(layout, theme));
    set(`ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`, slideLayoutRels());
  });
  set("ppt/slideMasters/slideMaster1.xml", slideMasterXml(layouts, theme));
  set("ppt/slideMasters/_rels/slideMaster1.xml.rels", slideMasterRels(layouts.length));
  set("ppt/notesMasters/notesMaster1.xml", notesMaster1Xml);
  set("ppt/notesMasters/_rels/notesMaster1.xml.rels", notesMaster1Rels);
  set("ppt/theme/theme1.xml", themeXml(theme, theme.name ?? "Carpenter"));
  set("ppt/theme/theme2.xml", themeXml(DEFAULT_THEME, "Notes"));

  for (const m of mediaParts) parts[m.path] = m.asset.bytes;

  set("_rels/.rels", relsXml([
    rel("rId1", RT.officeDocument, "ppt/presentation.xml"),
    rel("rId2", RT.coreProperties, "docProps/core.xml"),
  ]));
  set("docProps/core.xml", coreXml(bundle.manifest.title, bundle.manifest.author));

  const overrides = [
    "/ppt/presentation.xml|application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
    "/docProps/core.xml|application/vnd.openxmlformats-package.core-properties+xml",
    ...slideXmls.map((_, i) => `/ppt/slides/slide${i + 1}.xml|application/vnd.openxmlformats-officedocument.presentationml.slide+xml`),
    ...notesXmls.map((_, i) => `/ppt/notesSlides/notesSlide${i + 1}.xml|application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml`),
    ...chartParts.map((c) => `/ppt/charts/chart${c.index}.xml|application/vnd.openxmlformats-officedocument.drawingml.chart+xml`),
    "/ppt/slideMasters/slideMaster1.xml|application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml",
    ...layouts.map((_, i) => `/ppt/slideLayouts/slideLayout${i + 1}.xml|application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml`),
    "/ppt/notesMasters/notesMaster1.xml|application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml",
    "/ppt/theme/theme1.xml|application/vnd.openxmlformats-officedocument.theme+xml",
    "/ppt/theme/theme2.xml|application/vnd.openxmlformats-officedocument.theme+xml",
  ];
  set("[Content_Types].xml",
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="png" ContentType="image/png"/>` +
    `<Default Extension="jpg" ContentType="image/jpeg"/>` +
    `<Default Extension="jpeg" ContentType="image/jpeg"/>` +
    `<Default Extension="gif" ContentType="image/gif"/>` +
    `<Default Extension="svg" ContentType="image/svg+xml"/>` +
    `<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>` +
    overrides.map((o) => { const [pn, ct] = o.split("|") as [string, string]; return `<Override PartName="${pn}" ContentType="${ct}"/>`; }).join("") +
    `</Types>`);

  const zippable: Zippable = {};
  for (const [path, bytes] of Object.entries(parts)) zippable[path] = [bytes, { level: 6 }];
  return zipSync(zippable);
}

export { imageSize };
