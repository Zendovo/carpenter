import {
  effectiveSeries,
  formatCompact,
  isDarkColor,
  isPieChart,
  resolveColor,
  seriesColor,
  chartColors,
  showLegend,
  valueRange,
  type ChartElement,
  type ChartSpec,
  type Theme,
} from "@carpenter/dialect";

export interface ChartTheme {
  fg: string;
  muted: string;
  grid: string;
}

export function chartTheme(background: string): ChartTheme {
  const dark = isDarkColor(background);
  return dark
    ? { fg: "#F8FAFC", muted: "#94A3B8", grid: "rgba(148,163,184,0.22)" }
    : { fg: "#0F172A", muted: "#475569", grid: "rgba(15,23,42,0.12)" };
}

const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const n1 = (n: number): number => Math.round(n * 10) / 10;

function text(
  x: number,
  y: number,
  value: string,
  fill: string,
  size = 10.5,
  anchor: "start" | "middle" | "end" = "start",
  weight = 400,
): string {
  return (
    `<text x="${n1(x)}" y="${n1(y)}" fill="${fill}" font-size="${size}" font-weight="${weight}" ` +
    `text-anchor="${anchor}" dominant-baseline="middle" font-family="var(--font-minor)">${esc(value)}</text>`
  );
}

function rect(x: number, y: number, w: number, h: number, fill: string, rx = 0): string {
  return `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(Math.max(0, w))}" height="${n1(Math.max(0, h))}" rx="${rx}" fill="${fill}"/>`;
}

function truncate(s: string, max = 20): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

interface LegendItem {
  label: string;
  color: string;
}

function legendWidth(items: LegendItem[]): number {
  return items.reduce((sum, it) => sum + Math.min(it.label.length, 20) * 6.8 + 22, 0);
}

function legendSvg(
  items: LegendItem[],
  w: number,
  y: number,
  theme: ChartTheme,
): string {
  if (items.length === 0) return "";
  const total = legendWidth(items);
  let x = Math.max(6, (w - total) / 2);
  const parts: string[] = [];
  for (const item of items) {
    parts.push(rect(x, y - 5, 9, 9, item.color, 2));
    parts.push(text(x + 14, y, truncate(item.label), theme.muted, 12));
    x += Math.min(item.label.length, 20) * 6.8 + 22;
  }
  return parts.join("");
}

function niceStep(span: number): number {
  const raw = span / 5;
  if (raw <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const mult = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 4.5 ? 2.5 : norm <= 7 ? 5 : 10;
  return mult * mag;
}

function cartesianSvg(
  chart: ChartSpec,
  w: number,
  h: number,
  theme: ChartTheme,
  deckTheme: Theme,
): string {
  const parts: string[] = [];
  const titleH = chart.title ? 34 : 0;
  const horizontal = chart.kind === "bar";
  const legendItems: LegendItem[] = chart.series.map((s, i) => ({
    label: s.name,
    color: resolveColor(seriesColor(chart, i), deckTheme),
  }));
  const legend = showLegend(chart);
  const legendH = legend ? 30 : 0;

  if (chart.title) {
    parts.push(text(w / 2, 20, chart.title, theme.fg, 18.5, "middle", 600));
  }

  const longest = Math.max(...chart.categories.map((c) => c.length), 3);
  const left = horizontal ? Math.min(130, Math.max(54, longest * 6.6 + 12)) : 50;
  const right = 14;
  const top = titleH + 10;
  const bottom = 28 + legendH;
  const pw = Math.max(20, w - left - right);
  const ph = Math.max(20, h - top - bottom);
  const range = valueRange(chart);
  const step = niceStep(range.max - range.min);
  const lo = Math.floor(range.min / step) * step;
  const hi = Math.ceil(range.max / step) * step;
  const span = hi - lo || 1;
  const tickCount = Math.max(1, Math.min(10, Math.round(span / step)));

  const valuePos = (v: number): number =>
    horizontal ? left + ((v - lo) / span) * pw : top + ph - ((v - lo) / span) * ph;

  // Grid + value labels
  for (let i = 0; i <= tickCount; i++) {
    const v = lo + step * i;
    if (horizontal) {
      const x = valuePos(v);
      parts.push(
        `<line x1="${n1(x)}" y1="${top}" x2="${n1(x)}" y2="${n1(top + ph)}" stroke="${theme.grid}" stroke-width="1"/>`,
      );
      parts.push(text(x, top + ph + 16, formatCompact(v), theme.muted, 12, "middle"));
    } else {
      const y = valuePos(v);
      parts.push(
        `<line x1="${left}" y1="${n1(y)}" x2="${n1(left + pw)}" y2="${n1(y)}" stroke="${theme.grid}" stroke-width="1"/>`,
      );
      parts.push(text(left - 8, y, formatCompact(v), theme.muted, 12, "end"));
    }
  }

  // Baseline axis
  if (horizontal) {
    const x0 = valuePos(0);
    parts.push(`<line x1="${n1(x0)}" y1="${top}" x2="${n1(x0)}" y2="${n1(top + ph)}" stroke="${theme.muted}" stroke-opacity=".5" stroke-width="1"/>`);
  } else {
    const y0 = valuePos(0);
    parts.push(`<line x1="${left}" y1="${n1(y0)}" x2="${n1(left + pw)}" y2="${n1(y0)}" stroke="${theme.muted}" stroke-opacity=".5" stroke-width="1"/>`);
  }

  const cats = chart.categories;
  const n = cats.length;
  const band = (horizontal ? ph : pw) / Math.max(1, n);
  const series = chart.series;
  const stacked = !!chart.stacked && chart.kind !== "line";

  if (chart.kind === "column" || chart.kind === "bar") {
    const groupSize = band * 0.72;
    const barSize = stacked ? groupSize : groupSize / Math.max(1, series.length);
    const pos = new Array(n).fill(0) as number[];
    const neg = new Array(n).fill(0) as number[];

    series.forEach((s, si) => {
      const color = resolveColor(seriesColor(chart, si), deckTheme);
      for (let c = 0; c < n; c++) {
        const v = s.values[c] ?? 0;
        let from = 0;
        let to = v;
        if (stacked) {
          if (v >= 0) {
            from = pos[c]!;
            to = from + v;
            pos[c] = to;
          } else {
            from = neg[c]!;
            to = from + v;
            neg[c] = to;
          }
        }
        const start = horizontal ? valuePos(from) : valuePos(from);
        const end = horizontal ? valuePos(to) : valuePos(to);
        if (horizontal) {
          const y = top + band * c + (band - groupSize) / 2 + (stacked ? 0 : si * barSize);
          parts.push(rect(Math.min(start, end), y, Math.abs(end - start), barSize * 0.9, color, 2));
          if (chart.dataLabels) {
            parts.push(
              text(Math.max(start, end) + 6, y + barSize * 0.45, formatCompact(v), theme.muted, 11.5, "start"),
            );
          }
        } else {
          const x = left + band * c + (band - groupSize) / 2 + (stacked ? 0 : si * barSize);
          parts.push(rect(x, Math.min(start, end), barSize * 0.9, Math.abs(end - start), color, 2));
          if (chart.dataLabels) {
            parts.push(text(x + barSize * 0.45, Math.min(start, end) - 8, formatCompact(v), theme.muted, 11.5, "middle"));
          }
        }
      }
    });
  } else {
    // line / area
    const xAt = (c: number): number => left + band * (c + 0.5);
    const cumulative = new Array(n).fill(0) as number[];

    series.forEach((s, si) => {
      const color = resolveColor(seriesColor(chart, si), deckTheme);
      const pts: { x: number; y: number; v: number }[] = [];
      for (let c = 0; c < n; c++) {
        const raw = s.values[c] ?? 0;
        let v = raw;
        if (chart.stacked) {
          if (raw < 0) v = 0;
          v = (cumulative[c] ?? 0) + raw;
          cumulative[c] = v;
        }
        pts.push({ x: xAt(c), y: valuePos(v), v: raw });
      }
      const baseline = valuePos(0);
      const line = pts.map((p) => `${n1(p.x)},${n1(p.y)}`).join(" ");
      if (chart.kind === "area") {
        const closing = chart.stacked
          ? `${n1(pts[pts.length - 1]!.x)},${n1(baseline)} ${n1(pts[0]!.x)},${n1(baseline)}`
          : `${n1(pts[pts.length - 1]!.x)},${n1(baseline)} ${n1(pts[0]!.x)},${n1(baseline)}`;
        parts.push(
          `<polygon points="${line} ${closing}" fill="${color}" fill-opacity="${chart.stacked ? 0.35 : 0.16}" stroke="none"/>`,
        );
      }
      parts.push(
        `<polyline points="${line}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
      for (const p of pts) {
        parts.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="3" fill="${color}" stroke="${theme.fg}" stroke-opacity=".08" stroke-width="1"/>`);
        if (chart.dataLabels) {
          parts.push(text(p.x, p.y - 10, formatCompact(p.v), theme.muted, 11.5, "middle"));
        }
      }
    });
  }

  // Category labels
  for (let c = 0; c < n; c++) {
    if (horizontal) {
      parts.push(text(left - 8, top + band * (c + 0.5), truncate(cats[c]!, 22), theme.muted, 12, "end"));
    } else {
      parts.push(
        text(left + band * (c + 0.5), top + ph + 16, truncate(cats[c]!, 22), theme.muted, 12, "middle"),
      );
    }
  }

  if (legend) parts.push(legendSvg(legendItems, w, h - 9, theme));
  return parts.join("");
}

function polar(cx: number, cy: number, r: number, angle: number): { x: number; y: number } {
  return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
}

function pieSvg(chart: ChartSpec, w: number, h: number, theme: ChartTheme, deckTheme: Theme): string {
  const parts: string[] = [];
  const titleH = chart.title ? 34 : 0;
  const legend = showLegend(chart);
  const legendH = legend ? 30 : 0;
  const series = effectiveSeries(chart)[0];
  const cats = chart.categories;
  const values = cats.map((_, i) => Math.max(0, series?.values[i] ?? 0));
  const total = values.reduce((a, b) => a + b, 0);

  if (chart.title) parts.push(text(w / 2, 20, chart.title, theme.fg, 18.5, "middle", 600));

  const cx = w / 2;
  const cy = titleH + (h - titleH - legendH) / 2;
  const r = Math.max(20, Math.min(w, h - titleH - legendH) * 0.36);
  const inner = chart.kind === "doughnut" ? r * 0.55 : 0;

  if (total <= 0) {
    parts.push(text(cx, cy, "No data", theme.muted, 12, "middle"));
  } else {
    const colors = chartColors(chart).map((c) => resolveColor(c, deckTheme));
    let angle = -Math.PI / 2;
    for (let i = 0; i < values.length; i++) {
      const frac = values[i]! / total;
      if (frac <= 0) continue;
      const next = angle + frac * Math.PI * 2;
      const color = colors[i % colors.length]!;
      const large = frac > 0.5 ? 1 : 0;

      if (frac > 0.9999) {
        if (inner > 0) {
          parts.push(
            `<path fill-rule="evenodd" fill="${color}" d="M ${n1(cx - r)},${n1(cy)} a ${n1(r)},${n1(r)} 0 1,0 ${n1(r * 2)},0 a ${n1(r)},${n1(r)} 0 1,0 ${n1(-r * 2)},0 M ${n1(cx - inner)},${n1(cy)} a ${n1(inner)},${n1(inner)} 0 1,0 ${n1(inner * 2)},0 a ${n1(inner)},${n1(inner)} 0 1,0 ${n1(-inner * 2)},0"/>`,
          );
        } else {
          parts.push(`<circle cx="${n1(cx)}" cy="${n1(cy)}" r="${n1(r)}" fill="${color}"/>`);
        }
      } else if (inner > 0) {
        const o1 = polar(cx, cy, r, angle);
        const o2 = polar(cx, cy, r, next);
        const i2 = polar(cx, cy, inner, next);
        const i1 = polar(cx, cy, inner, angle);
        parts.push(
          `<path fill="${color}" d="M ${n1(o1.x)},${n1(o1.y)} A ${n1(r)},${n1(r)} 0 ${large},1 ${n1(o2.x)},${n1(o2.y)} L ${n1(i2.x)},${n1(i2.y)} A ${n1(inner)},${n1(inner)} 0 ${large},0 ${n1(i1.x)},${n1(i1.y)} Z"/>`,
        );
      } else {
        const p1 = polar(cx, cy, r, angle);
        const p2 = polar(cx, cy, r, next);
        parts.push(
          `<path fill="${color}" d="M ${n1(cx)},${n1(cy)} L ${n1(p1.x)},${n1(p1.y)} A ${n1(r)},${n1(r)} 0 ${large},1 ${n1(p2.x)},${n1(p2.y)} Z"/>`,
        );
      }

      if (chart.dataLabels) {
        const mid = angle + (next - angle) / 2;
        const at = polar(cx, cy, r * (inner > 0 ? 0.78 : 0.62), mid);
        parts.push(text(at.x, at.y, `${Math.round(frac * 100)}%`, "#FFFFFF", 12, "middle", 600));
      }
      angle = next;
    }
  }

  if (legend) {
    const colors = chartColors(chart).map((c) => resolveColor(c, deckTheme));
    const items: LegendItem[] = cats.map((label, i) => ({
      label,
      color: colors[i % colors.length]!,
    }));
    parts.push(legendSvg(items, w, h - 9, theme));
  }
  return parts.join("");
}

export function renderChart(el: ChartElement, theme: ChartTheme, deckTheme: Theme): string {
  const w = Math.max(1, el.box.w);
  const h = Math.max(1, el.box.h);
  const inner = isPieChart(el.chart.kind)
    ? pieSvg(el.chart, w, h, theme, deckTheme)
    : cartesianSvg(el.chart, w, h, theme, deckTheme);
  return (
    `<svg viewBox="0 0 ${n1(w)} ${n1(h)}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" ` +
    `role="img" aria-label="${esc(el.alt ?? el.chart.title ?? "chart")}" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`
  );
}
