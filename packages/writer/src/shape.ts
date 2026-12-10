import type { Box, ShapeElement, Theme, VectorPath } from "@carpenter/dialect";
import { isConnectorShape, shapeGeometryKind } from "@carpenter/dialect";
import { emu, esc } from "./xml.js";
import { fillXml } from "./theme-build.js";

const FREEHAND = new Set(["polyline", "scribble"]);

function dashXml(dash: string | undefined): string {
  if (dash === "dash") return `<a:prstDash val="dash"/>`;
  if (dash === "dot") return `<a:prstDash val="sysDot"/>`;
  return `<a:prstDash val="solid"/>`;
}

function arrowEnds(el: ShapeElement): string {
  const arrow = el.arrow ?? (el.shape === "arrow" ? "end" : undefined);
  const head = arrow === "start" || arrow === "both" ? `<a:headEnd type="triangle" w="med" len="med"/>` : "";
  const tail = arrow === "end" || arrow === "both" ? `<a:tailEnd type="triangle" w="med" len="med"/>` : "";
  return head + tail;
}

function lineXml(el: ShapeElement, theme: Theme): string {
  const width = Math.max(0, el.stroke?.width ?? 2);
  if (width === 0) return `<a:ln><a:noFill/></a:ln>`;
  return `<a:ln w="${emu(width)}" cap="rnd">` +
    `<a:solidFill>${fillXml(el.stroke?.color ?? "dk1", theme)}</a:solidFill>` +
    dashXml(el.stroke?.dash) + arrowEnds(el) +
    `</a:ln>`;
}

function fillBlock(el: ShapeElement, theme: Theme): string {
  const lineLike = isConnectorShape(el.shape) || FREEHAND.has(el.shape);
  if (lineLike || el.fill === "none") return `<a:noFill/>`;
  return `<a:solidFill>${fillXml(el.fill ?? "accent1", theme)}</a:solidFill>`;
}

function xfrm(el: ShapeElement): string {
  const flip = `${el.flipH ? ' flipH="1"' : ""}${el.flipV ? ' flipV="1"' : ""}`;
  const { x, y, w, h } = el.box;
  const left = emu(x);
  const top = emu(y);
  const connector = isConnectorShape(el.shape);
  const width = connector ? emu(x + w) - left : emu(w);
  const height = connector ? emu(y + h) - top : emu(h);
  return `<a:xfrm${flip}><a:off x="${left}" y="${top}"/>` +
    `<a:ext cx="${width}" cy="${height}"/></a:xfrm>`;
}

export function pathGeometryXml(paths: VectorPath[], box: Box): string {
  const w = Math.max(1, emu(box.w));
  const h = Math.max(1, emu(box.h));
  const commands = paths.map(({ points, closed }) => points.map((p, i) => {
      const x = Math.round(p.x * w);
      const y = Math.round(p.y * h);
      const tag = i === 0 ? "moveTo" : "lnTo";
      return `<a:${tag}><a:pt x="${x}" y="${y}"/></a:${tag}>`;
    }).join("") + (closed ? "<a:close/>" : "")).join("");
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/>` +
    `<a:rect l="l" t="t" r="r" b="b"/>` +
    `<a:pathLst><a:path w="${w}" h="${h}">${commands}</a:path></a:pathLst></a:custGeom>`;
}

function prstGeom(el: ShapeElement): string {
  const shape = shapeGeometryKind(el);
  const prst =
    shape === "elbow" ? "bentConnector3" :
    shape === "curve" ? "curvedConnector3" :
    shape === "arrow" ? "line" :
    shape;
  return `<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>`;
}

/**
 * Native OOXML for shape/line elements. Connectors stay connectors (with
 * arrowheads); polyline/scribble become custom-geometry freeforms.
 */
export function shapeXml(el: ShapeElement, id: number, theme: Theme): string {
  const name = esc(el.alt ?? `${el.shape} ${id - 1}`);

  if (FREEHAND.has(el.shape) || el.shape === "path") {
    const points = el.points && el.points.length >= 2 ? el.points : [{ x: 0, y: 0 }, { x: 1, y: 1 }];
    const paths = el.shape === "path" ? el.paths ?? [] : [{ points }];
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
      `<p:spPr>${xfrm(el)}${pathGeometryXml(paths, el.box)}${fillBlock(el, theme)}${lineXml(el, theme)}</p:spPr></p:sp>`;
  }

  if (isConnectorShape(el.shape)) {
    return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>` +
      `<p:spPr>${xfrm(el)}${prstGeom(el)}<a:noFill/>${lineXml(el, theme)}</p:spPr></p:cxnSp>`;
  }

  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(el)}${prstGeom(el)}${fillBlock(el, theme)}${lineXml(el, theme)}</p:spPr></p:sp>`;
}
