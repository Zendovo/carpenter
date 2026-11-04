import type { ShapeElement, Theme } from "@carpenter/dialect";
import { resolveColor } from "@carpenter/dialect";

const LINE_KINDS = new Set(["line", "arrow", "elbow", "curve", "polyline", "scribble"]);

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function dashArray(dash: string | undefined, width: number): string {
  if (dash === "dash") return `${Math.max(4, width * 3)} ${Math.max(3, width * 2)}`;
  if (dash === "dot") return `${Math.max(1, width)} ${Math.max(3, width * 2)}`;
  return "";
}

function starPoints(w: number, h: number): string {
  const pts: string[] = [];
  const cx = w / 2;
  const cy = h / 2;
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const radius = i % 2 === 0 ? 0.5 : 0.21;
    pts.push(`${(cx + Math.cos(angle) * w * radius).toFixed(2)},${(cy + Math.sin(angle) * h * radius).toFixed(2)}`);
  }
  return pts.join(" ");
}

/**
 * SVG for a native shape/line element. The renderer wraps this in an `.el`
 * positioned box; everything is drawn in the box's local coordinates.
 */
export function renderShape(el: ShapeElement, theme: Theme): string {
  const w = el.box.w;
  const h = el.box.h;
  const lineLike = LINE_KINDS.has(el.shape);
  const fillRef = el.fill ?? (lineLike ? "none" : "accent1");
  const fill = fillRef === "none" ? "none" : resolveColor(fillRef, theme);
  const stroke = resolveColor(el.stroke?.color ?? "dk1", theme);
  const width = Math.max(0, el.stroke?.width ?? 2);
  const dash = dashArray(el.stroke?.dash, width);
  const arrow = el.arrow ?? (el.shape === "arrow" ? "end" : undefined);
  const markerId = safeId(el.id);
  const common = `fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${width}"` +
    (dash ? ` stroke-dasharray="${dash}"` : "") +
    (lineLike ? ' stroke-linecap="round" stroke-linejoin="round"' : "");
  const markerEnd = arrow === "end" || arrow === "both" ? ` marker-end="url(#arrow-end-${markerId})"` : "";
  const markerStart = arrow === "start" || arrow === "both" ? ` marker-start="url(#arrow-start-${markerId})"` : "";
  const markers = arrow
    ? `<defs>
        ${arrow === "end" || arrow === "both" ? `<marker id="arrow-end-${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${esc(stroke)}"/></marker>` : ""}
        ${arrow === "start" || arrow === "both" ? `<marker id="arrow-start-${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="${esc(stroke)}"/></marker>` : ""}
      </defs>`
    : "";

  let body = "";
  switch (el.shape) {
    case "rect":
      body = `<rect x="0" y="0" width="${w}" height="${h}" ${common}/>`;
      break;
    case "roundRect": {
      const r = Math.min(w, h) * 0.08;
      body = `<rect x="0" y="0" width="${w}" height="${h}" rx="${r}" ry="${r}" ${common}/>`;
      break;
    }
    case "ellipse":
      body = `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" ${common}/>`;
      break;
    case "triangle":
      body = `<polygon points="${w / 2},0 ${w},${h} 0,${h}" ${common}/>`;
      break;
    case "diamond":
      body = `<polygon points="${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}" ${common}/>`;
      break;
    case "hexagon":
      body = `<polygon points="${w * 0.25},0 ${w * 0.75},0 ${w},${h / 2} ${w * 0.75},${h} ${w * 0.25},${h} 0,${h / 2}" ${common}/>`;
      break;
    case "star5":
      body = `<polygon points="${starPoints(w, h)}" ${common}/>`;
      break;
    case "line":
    case "arrow":
      body = `<line x1="0" y1="0" x2="${w}" y2="${h}" ${common}${markerStart}${markerEnd}/>`;
      break;
    case "elbow":
      body = `<path d="M0,0 L${w / 2},0 L${w / 2},${h} L${w},${h}" ${common}${markerStart}${markerEnd}/>`;
      break;
    case "curve":
      body = `<path d="M0,0 C${w * 0.35},0 ${w * 0.65},${h} ${w},${h}" ${common}${markerStart}${markerEnd}/>`;
      break;
    case "polyline":
    case "scribble": {
      const pts = el.points && el.points.length >= 2 ? el.points : [{ x: 0, y: 0 }, { x: 1, y: 1 }];
      const points = pts.map((p) => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`).join(" ");
      body = `<polyline points="${points}" fill="none" stroke="${esc(stroke)}" stroke-width="${width}"` +
        (dash ? ` stroke-dasharray="${dash}"` : "") +
        ' stroke-linecap="round" stroke-linejoin="round"' +
        `${markerStart}${markerEnd}/>`;
      break;
    }
  }

  const flip = el.flipH || el.flipV
    ? `transform="translate(${el.flipH ? w : 0},${el.flipV ? h : 0}) scale(${el.flipH ? -1 : 1},${el.flipV ? -1 : 1})"`
    : "";
  const content = flip ? `<g ${flip}>${body}</g>` : body;
  return `<svg class="shape-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(el.alt ?? el.shape)}">${markers}${content}</svg>`;
}
