import type { Layout, LayoutSlot, SlotStyle, Theme } from "@carpenter/dialect";
import { isThemeColor } from "@carpenter/dialect";
import { cpt, emu, esc, hex, NS } from "./xml.js";

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const A = `xmlns:a="${NS.a}"`;
const P = `xmlns:p="${NS.p}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"`;
const GROUP =
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;

const FMT_SCHEME =
  `<a:fmtScheme name="T0">` +
  `<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>` +
  `<a:lnStyleLst><a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst>` +
  `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
  `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>` +
  `</a:fmtScheme>`;

const ALIGN: Record<string, string> = { left: "l", center: "ctr", right: "r", justify: "just" };
const ANCHOR: Record<string, string> = { top: "t", middle: "ctr", bottom: "b" };

export function fillXml(color: string, theme: Theme): string {
  if (isThemeColor(color)) return `<a:schemeClr val="${color}"/>`;
  return `<a:srgbClr val="${hex(color)}"/>`;
}

function fontXml(font: string | undefined): string {
  const typeface = font === "major" ? "+mj-lt" : !font || font === "minor" ? "+mn-lt" : font;
  return `<a:latin typeface="${esc(typeface)}"/>`;
}

export function themeXml(theme: Theme, name = "Carpenter"): string {
  const color = (key: keyof Theme["colors"]) =>
    `<a:${key}><a:srgbClr val="${hex(theme.colors[key])}"/></a:${key}>`;
  const keys: (keyof Theme["colors"])[] = [
    "dk1",
    "lt1",
    "dk2",
    "lt2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
    "hlink",
    "folHlink",
  ];
  return (
    `${XML}<a:theme ${A} name="${esc(theme.name ?? name)}"><a:themeElements>` +
    `<a:clrScheme name="${esc(theme.name ?? name)}">${keys.map(color).join("")}</a:clrScheme>` +
    `<a:fontScheme name="${esc(theme.name ?? name)}">` +
    `<a:majorFont><a:latin typeface="${esc(theme.fonts.major)}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="${esc(theme.fonts.minor)}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>` +
    `</a:fontScheme>${FMT_SCHEME}</a:themeElements></a:theme>`
  );
}

const lvl = (n: number) =>
  `<a:lvl${n}pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="1500" kern="1200">` +
  `<a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;

export function slideMasterXml(layouts: Layout[], theme: Theme): string {
  return (
    `${XML}<p:sldMaster ${P}><p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>${GROUP}</p:spTree></p:cSld>` +
    `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
    `<p:sldLayoutIdLst>${layouts
      .map((_, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="rId${i + 1}"/>`)
      .join("")}</p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="4400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>` +
    `<p:bodyStyle>${[1, 2, 3, 4, 5].map(lvl).join("")}</p:bodyStyle>` +
    `<p:otherStyle>${lvl(1)}</p:otherStyle></p:txStyles></p:sldMaster>`
  );
}

export function slideMasterRels(layoutCount: number): string {
  const rels = [
    ...Array.from(
      { length: layoutCount },
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${i + 1}.xml"/>`,
    ),
    `<Relationship Id="rId${layoutCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>`,
  ];
  return `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`;
}

export function slideLayoutRels(): string {
  return (
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
    `</Relationships>`
  );
}

function layoutType(layout: Layout): string {
  switch (layout.id) {
    case "title":
      return "title";
    case "title-body":
      return "obj";
    case "section":
      return "secHead";
    case "two-column":
      return "twoColTx";
    case "blank":
      return "blank";
    default:
      return "blank";
  }
}

function slotLstStyle(style: SlotStyle | undefined, theme: Theme): string {
  if (!style) return `<a:lstStyle/>`;
  const pPrAttrs = style.align ? ` algn="${ALIGN[style.align]}"` : "";
  const defAttrs = [
    style.size ? ` sz="${cpt(style.size)}"` : "",
    style.bold ? ' b="1"' : "",
    style.italic ? ' i="1"' : "",
  ].join("");
  const fill = style.color ? `<a:solidFill>${fillXml(style.color, theme)}</a:solidFill>` : "";
  return (
    `<a:lstStyle><a:lvl1pPr${pPrAttrs}><a:defRPr${defAttrs}>` +
    `${fill}${fontXml(style.font)}</a:defRPr></a:lvl1pPr></a:lstStyle>`
  );
}

function slotShape(slot: LayoutSlot, id: number, theme: Theme): string {
  const ph = `<p:ph type="${slot.placeholder}"${slot.idx !== undefined ? ` idx="${slot.idx}"` : ""}/>`;
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(slot.id)}"/>` +
    `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${emu(slot.box.x)}" y="${emu(slot.box.y)}"/>` +
    `<a:ext cx="${emu(slot.box.w)}" cy="${emu(slot.box.h)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" anchor="${ANCHOR[slot.style?.vAlign ?? "top"]}"/>` +
    `${slotLstStyle(slot.style, theme)}<a:p/></p:txBody></p:sp>`
  );
}

export function slideLayoutXml(layout: Layout, theme: Theme): string {
  const bg = layout.background
    ? `<p:bg><p:bgPr><a:solidFill>${fillXml(layout.background.color, theme)}</a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    : "";
  return (
    `${XML}<p:sldLayout ${P} type="${layoutType(layout)}" preserve="1">` +
    `<p:cSld name="${esc(layout.name ?? layout.id)}">${bg}` +
    `<p:spTree>${GROUP}${layout.slots.map((s, i) => slotShape(s, i + 2, theme)).join("")}</p:spTree>` +
    `</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`
  );
}
