import type { DrawMark, MarkIntent, MarkPoint } from "@carpenter/dialect";

/**
 * Markup is drawn above an arbitrary slide (white, black, photos, gradients).
 * A single stroke colour can never contrast with every background, so every
 * mark is drawn as a light keyline, a dark keyline, then the semantic core.
 */
export const MARK_COLORS: Record<MarkIntent, string> = {
  destructive: "#FF2E4D",
  change: "#00D1FF",
};

export const MARK_INTENT_LABELS: Record<MarkIntent, string> = {
  destructive: "Remove / replace",
  change: "Change",
};

export const MARK_STROKE = { core: 4, dark: 8, light: 11 } as const;

const LIGHT_KEYLINE = "#FFFFFF";
const DARK_KEYLINE = "#0B0B12";

export interface MarkupSvgOpts {
  showNumbers?: boolean;
  showLabels?: boolean;
  className?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function escXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
}

function pathFor(mark: DrawMark): MarkPoint[] {
  if (mark.tool === "pen") return mark.points?.length ? mark.points : [];
  if (mark.tool === "arrow") {
    const pts = mark.points ?? [];
    const from = mark.from ?? pts[0];
    const to = mark.to ?? pts[pts.length - 1];
    return from && to ? [from, to] : [];
  }
  return [];
}

function tripleStroke(inner: string, color: string): string {
  return (
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">` +
    `<g stroke="${LIGHT_KEYLINE}" stroke-opacity="0.95" stroke-width="${MARK_STROKE.light}">${inner}</g>` +
    `<g stroke="${DARK_KEYLINE}" stroke-opacity="0.9" stroke-width="${MARK_STROKE.dark}">${inner}</g>` +
    `<g stroke="${color}" stroke-width="${MARK_STROKE.core}">${inner}</g>` +
    `</g>`
  );
}

function polyline(points: MarkPoint[]): string {
  const list = points.length === 1 ? [points[0]!, points[0]!] : points;
  return `<polyline points="${list.map((p) => `${p.x},${p.y}`).join(" ")}"/>`;
}

function arrowHead(from: MarkPoint, to: MarkPoint, color: string): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return "";
  const ux = dx / len;
  const uy = dy / len;
  const baseX = to.x - ux * 15;
  const baseY = to.y - uy * 15;
  const px = -uy * 7;
  const py = ux * 7;
  const points = `${to.x},${to.y} ${baseX + px},${baseY + py} ${baseX - px},${baseY - py}`;
  return (
    `<polygon points="${points}" fill="none" stroke="${LIGHT_KEYLINE}" stroke-opacity="0.95" stroke-width="9" stroke-linejoin="round"/>` +
    `<polygon points="${points}" fill="none" stroke="${DARK_KEYLINE}" stroke-opacity="0.9" stroke-width="6" stroke-linejoin="round"/>` +
    `<polygon points="${points}" fill="${color}" stroke="${color}" stroke-width="1" stroke-linejoin="round"/>`
  );
}

function pin(point: MarkPoint, color: string): string {
  return (
    `<circle cx="${point.x}" cy="${point.y}" r="11" fill="none" stroke="${LIGHT_KEYLINE}" stroke-width="4"/>` +
    `<circle cx="${point.x}" cy="${point.y}" r="11" fill="none" stroke="${DARK_KEYLINE}" stroke-width="2"/>` +
    `<circle cx="${point.x}" cy="${point.y}" r="8" fill="${color}" stroke="${DARK_KEYLINE}" stroke-width="1.5"/>` +
    `<circle cx="${point.x}" cy="${point.y}" r="2.6" fill="${LIGHT_KEYLINE}"/>`
  );
}

function region(mark: DrawMark, color: string): string {
  const b = mark.box;
  if (mark.tool === "ellipse") {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    return tripleStroke(`<ellipse cx="${cx}" cy="${cy}" rx="${b.w / 2}" ry="${b.h / 2}"/>`, color);
  }
  return tripleStroke(
    `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8"/>`,
    color,
  );
}

function badgePoint(mark: DrawMark): MarkPoint {
  if (mark.tool === "pin") {
    const p = mark.to ?? mark.from;
    if (p) return { x: clamp(p.x, 12, 1268), y: clamp(p.y - 24, 12, 708) };
  }
  const b = mark.box;
  const x = clamp(b.x + 2, 12, 1268);
  const y = b.y > 26 ? b.y - 12 : clamp(b.y + b.h + 12, 12, 708);
  return { x, y };
}

function badge(mark: DrawMark): string {
  const color = MARK_COLORS[mark.intent];
  const p = badgePoint(mark);
  return (
    `<g transform="translate(${p.x},${p.y})">` +
    `<circle r="12" fill="${DARK_KEYLINE}" fill-opacity="0.9"/>` +
    `<circle r="10" fill="${color}" stroke="${LIGHT_KEYLINE}" stroke-width="1.5"/>` +
    `<text text-anchor="middle" dominant-baseline="central" font-family="Inter, ui-sans-serif, sans-serif" ` +
    `font-size="10" font-weight="700" fill="${DARK_KEYLINE}">${mark.n}</text>` +
    `</g>`
  );
}

function labelPill(mark: DrawMark): string {
  const label = mark.label?.trim();
  if (!label) return "";
  const maxChars = 52;
  const text = label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
  const width = clamp(text.length * 6.2 + 16, 36, 340);
  const b = mark.box;
  const x = clamp(b.x, 4, 1280 - width - 4);
  let y = b.y + b.h + 6;
  if (y + 21 > 716) y = b.y - 23;
  y = clamp(y, 4, 696);
  const color = MARK_COLORS[mark.intent];
  return (
    `<g>` +
    `<rect x="${x}" y="${y}" width="${width}" height="18" rx="4" fill="${DARK_KEYLINE}" fill-opacity="0.9" ` +
    `stroke="${color}" stroke-opacity="0.75" stroke-width="1"/>` +
    `<text x="${x + width / 2}" y="${y + 12.5}" text-anchor="middle" ` +
    `font-family="Inter, ui-sans-serif, sans-serif" font-size="11" font-weight="500" fill="#F8FAFC">${escXml(text)}</text>` +
    `</g>`
  );
}

function markSvg(mark: DrawMark, showNumbers: boolean, showLabels: boolean): string {
  const color = MARK_COLORS[mark.intent];
  const points = pathFor(mark);
  const parts: string[] = [];

  if (mark.tool === "pin") {
    const p = mark.to ?? mark.from;
    if (p) parts.push(pin(p, color));
  } else if (mark.tool === "arrow") {
    if (points.length >= 2) {
      parts.push(tripleStroke(polyline(points), color));
      parts.push(arrowHead(points[points.length - 2]!, points[points.length - 1]!, color));
    }
  } else if (mark.tool === "rect" || mark.tool === "ellipse") {
    parts.push(region(mark, color));
  } else if (points.length > 0) {
    parts.push(tripleStroke(polyline(points), color));
  }

  if (showNumbers) parts.push(badge(mark));
  if (showLabels) parts.push(labelPill(mark));
  return `<g data-mark-id="${escXml(mark.id)}" data-mark-n="${mark.n}">${parts.join("")}</g>`;
}

/** Render a complete markup overlay for one slide (coordinates are 0..1280/0..720). */
export function renderMarkupSvg(marks: DrawMark[], opts: MarkupSvgOpts = {}): string {
  const showNumbers = opts.showNumbers ?? true;
  const showLabels = opts.showLabels ?? true;
  const className = opts.className ?? "markup-overlay";
  const body = marks.map((mark) => markSvg(mark, showNumbers, showLabels)).join("");
  return (
    `<svg class="${className}" viewBox="0 0 1280 720" preserveAspectRatio="none" aria-hidden="true" ` +
    `style="position:absolute;inset:0;z-index:3;width:100%;height:100%;pointer-events:none;overflow:visible">` +
    body +
    `</svg>`
  );
}
