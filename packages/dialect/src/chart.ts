import type { ChartKind, ChartSpec } from "./types.js";

/** Series take theme accents by default, so a theme switch recolors native charts. */
export const DEFAULT_CHART_COLORS = [
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
] as const;

export const isPieChart = (kind: ChartKind): boolean => kind === "pie" || kind === "doughnut";
export const isCartesianChart = (kind: ChartKind): boolean => !isPieChart(kind);

export function chartColors(chart: ChartSpec): string[] {
  return chart.colors && chart.colors.length > 0 ? chart.colors : [...DEFAULT_CHART_COLORS];
}

export function seriesColor(chart: ChartSpec, index: number): string {
  const colors = chartColors(chart);
  return colors[index % colors.length]!;
}

export function showLegend(chart: ChartSpec): boolean {
  return chart.legend ?? (isPieChart(chart.kind) || chart.series.length > 1);
}

/** Relative-luminance test used by the renderer and exporter to pick readable chart text. */
export function isDarkColor(hex: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1]!, 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]! < 0.4;
}

/** Pie/doughnut render a single series; the checker warns when extras are supplied. */
export function effectiveSeries(chart: ChartSpec) {
  return isPieChart(chart.kind) ? chart.series.slice(0, 1) : chart.series;
}

export interface ValueRange {
  min: number;
  max: number;
}

/** Data extent for cartesian axes, including zero and stacked sums. */
export function valueRange(chart: ChartSpec): ValueRange {
  const series = effectiveSeries(chart);
  let min = 0;
  let max = 0;

  if (chart.stacked && isCartesianChart(chart.kind)) {
    for (let c = 0; c < chart.categories.length; c++) {
      let sum = 0;
      for (const s of series) sum += s.values[c] ?? 0;
      min = Math.min(min, sum);
      max = Math.max(max, sum);
    }
  } else {
    for (const s of series) {
      for (const v of s.values) {
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
  }

  if (max === min) max = min + 1;
  const pad = (max - min) * 0.08;
  const lo = min < 0 ? min - pad : 0;
  const hi = max > 0 ? max + pad : 0;
  return { min: lo, max: hi };
}

/** Compact axis/label formatting shared by the renderer and tests. */
export function formatCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}${trim(abs / 1_000_000_000)}B`;
  if (abs >= 1_000_000) return `${sign}${trim(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}${trim(abs / 1_000)}k`;
  return `${sign}${trim(abs)}`;
}

function trim(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
